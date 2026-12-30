// Audit the frozen plan and both process lifetimes before computing any paired differences.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { Attempt as Reservation } from "../../src/agent/budget.ts";
import type { AnalysisReport, Evidence } from "../../src/analysis/task.ts";
import type { ToolTrace } from "../../src/tools/trace.ts";
import { checkFrozen, checkSingle, evidence, tools } from "./assertions.ts";
import { recoveryTimes } from "./process.ts";
import { type Attempt, plan, type Run, type Sample } from "./protocol.ts";

const checkpoints = {
	read_dependency: "load_releases",
	load_releases: "extract_changes",
	extract_changes: "find_usage",
	find_usage: "assess_impact",
	prepared: "agent_analysis",
	agent_analysis: "assess_impact",
	response_received: "agent_analysis",
	settled: "agent_analysis",
} as const;

export type Spec = { id: string; kind: "R1" | "R2"; point: keyof typeof checkpoints; order: "AB" | "BA" | "B" };
type Disk = { database: number; wal: number; snapshots: number; telemetry: number };
export type Measurement = Sample & {
	extra?: { prefix: Evidence[]; reads?: ToolTrace[] };
	resources?: { beforeDisk: Disk; afterDisk: Disk; userCPUTime: number; systemCPUTime: number; maxRSS: number };
	replayStarted?: number;
	replayEnded?: number;
	report?: AnalysisReport;
	evidence?: Evidence[];
	retries?: Pick<Reservation, "attemptId" | "retryOf" | "retryReason">[];
};
export type ProcessRecord = Attempt & { done?: boolean; sample?: Measurement };
export type Observation = { id: string; attempts: ProcessRecord[]; failure?: string };

export const cases: Spec[] = [];
for (const point of [
	"read_dependency",
	"load_releases",
	"extract_changes",
	"find_usage",
	"prepared",
	"agent_analysis",
] as const) {
	for (const [i, order] of (["AB", "BA", "BA", "AB"] as const).entries())
		cases.push({ kind: "R1", point, order, id: `R1-${point}-${i + 1}` });
}
for (const point of ["response_received", "settled", "agent_analysis"] as const)
	for (let i = 1; i <= 3; i++) cases.push({ kind: "R2", point, order: "B", id: `R2-${point}-${i}` });

export function score(rows: Observation[]) {
	const observed = new Map(rows.map((row) => [row.id, row]));
	assert.equal(observed.size, rows.length, "duplicate run ID");
	assert(
		rows.every((row) => cases.some((spec) => spec.id === row.id)),
		"unplanned run ID",
	);
	const pairs: Extract<ReturnType<typeof measure>, { kind: "R1" }>[] = [];
	const windows = [];
	const failures = [];
	for (const spec of cases) {
		const row = observed.get(spec.id);
		try {
			assert(row, "not_run");
			assert(!row.failure, row.failure);
			const result = measure(spec, row);
			if (result.kind === "R1") pairs.push(result);
			else windows.push(result);
		} catch (error) {
			failures.push({ id: spec.id, reason: error instanceof Error ? error.message : String(error) });
		}
	}
	const summary = {
		R1: { planned: cases.filter((s) => s.kind === "R1").length, passed: pairs.length },
		R2: { planned: cases.filter((s) => s.kind === "R2").length, passed: windows.length },
		A: totals(pairs.map((p) => p.A)),
		B: totals(pairs.map((p) => p.B)),
		deltas: Object.fromEntries(
			fields.map((key) => {
				const values = pairs.map((pair) => pair.delta[key]);
				return [
					key,
					{
						...distribution(values),
						negative: values.filter((v) => v < 0).length,
						positive: values.filter((v) => v > 0).length,
						tied: values.filter((v) => v === 0).length,
					},
				];
			}),
		),
	};
	return { summary, pairs, windows, failures };
}

function measure(spec: Spec, row: Observation) {
	const { attempts } = row;
	assert.deepEqual(
		attempts.map((a) => a.role),
		["start", ...spec.order],
	);
	const seed = attempts[0];
	assert(seed.hit && !seed.done && !seed.timeout && seed.signal === "SIGKILL" && seed.code === null, "missed fault");
	const start = seed.sample;
	assert(seed.pid && start?.pid === seed.pid && start.boundary?.point === spec.point);
	const last = start.phases.at(-1);
	assert(last && last.taskId === start.boundary.taskId);
	if (spec.point === "settled" || spec.point === "response_received") {
		assert.equal(last.point, spec.point);
		assert.equal(last.phase, "agent_analysis");
	} else {
		assert.equal(last.kind, "committed");
		assert.equal(last.phase, spec.point === "prepared" ? "load_releases" : spec.point);
		assert.equal(last.next, checkpoints[spec.point]);
	}
	const b = branch(spec, attempts, "B");
	if (spec.kind === "R2") {
		const { point } = spec;
		const old = b.before.tasks[0].attempts;
		const final = b.after.tasks[0].attempts;
		const retry =
			point === "agent_analysis" ? undefined : point === "settled" ? "interrupted_phase" : "interrupted_request";
		assert.deepEqual([start.requests, b.requests], [2, retry ? 1 : 0]);
		assert.deepEqual(
			old.map((a) => a.settlement),
			["settled", point === "response_received" ? "reserved" : "settled"],
		);
		assert.deepEqual(
			final.map((a) => a.status),
			["toolUse", point === "response_received" ? "unknown" : "stop", ...(retry ? ["stop"] : [])],
		);
		assert.deepEqual(
			final.map((a) => a.settlement),
			["settled", point === "response_received" ? "unknown" : "settled", ...(retry ? ["settled"] : [])],
		);
		assert.equal(b.before.tasks[0].queries, 1);
		assert.deepEqual(
			b.retries?.map((r) => r.attemptId),
			final.map((a) => a.attemptId),
		);
		assert.equal(b.retries?.[2]?.retryReason, retry);
		assert.equal(b.retries?.[2]?.retryOf, retry ? old[1].attemptId : undefined);
		assert.equal(b.reads.length, 0);
		return {
			...spec,
			kind: "R2" as const,
			receipts: [start.requests, b.requests],
			retry: retry ?? null,
			unknown: final.filter((a) => a.settlement === "unknown").length,
		};
	}
	const a = branch(spec, attempts, "A");
	assert.deepEqual(a.before, b.before);
	assert.deepEqual(a.beforeDisk, b.beforeDisk);
	assert.deepEqual(a.report, b.report);
	assert.deepEqual(a.after.inbox, b.after.inbox);
	assert.deepEqual(a.after.events, b.after.events);
	assert.deepEqual(a.facts, b.facts);
	assert.equal(a.requests, b.requests);
	const A = a.metrics,
		B = b.metrics;
	const delta = Object.fromEntries(fields.map((key) => [key, B[key] - A[key]]));
	return { ...spec, kind: "R1" as const, A, B, delta };
}

function branch(spec: Spec, attempts: ProcessRecord[], role: "A" | "B") {
	const seed = attempts[0],
		first = seed.sample;
	const next = attempts.find((a) => a.role === role);
	assert(
		first?.boundary &&
			next?.pid &&
			next.done &&
			!next.timeout &&
			!next.hit &&
			next.code === 0 &&
			next.signal === null,
		"invalid worker exit",
	);
	const sample = next.sample;
	assert(
		sample &&
			sample.pid === next.pid &&
			sample.before &&
			sample.after &&
			sample.report &&
			sample.evidence &&
			sample.resources,
	);
	const { before, after, resources, report, requests, evidence: entries } = sample;
	const run: Run = {
		scenario: spec.kind === "R1" ? "F07" : "F08",
		fixtureId: "B",
		faultPoint: spec.point,
		category: "recovery",
		expected: "notify",
		runId: spec.id,
		manual: 0,
		attempts,
		status: "not_run",
	};
	assert.equal(before.scheduling, "paused");
	checkSingle(run, before, checkpoints[spec.point]);
	checkFrozen(before, after);
	checkSingle(run, after);
	const prior = before.tasks[0],
		task = after.tasks[0];
	assert.equal(prior.taskId, first.boundary.taskId);
	assert.equal(prior.input.analysisId, first.boundary.analysisId);
	assert.equal(prior.restarts, 1);
	assert.equal(sample.phases.find((p) => p.kind === "phase_started")?.phase, prior.checkpoint);
	assert.equal(report.reportId, task.terminalReport);
	assert.deepEqual(report.impact, task.report?.impact);
	assert.deepEqual(
		entries.map((e) => e.kind),
		evidence,
	);
	assert.equal(task.attempts.length, first.requests + requests);
	assert.equal(new Set(task.attempts.map((a) => a.attemptId)).size, task.attempts.length);
	assert.deepEqual(
		sample.scans.map((s) => [s.kind, s.duplicates, s.created.length]),
		[["checked", 1, 0]],
	);
	const model = spec.kind === "R2" || spec.point === "prepared" || spec.point === "agent_analysis";
	assert.equal(task.input.agent?.modelId, model ? "faux-1" : undefined);
	if (model) {
		assert.equal(task.input.agent?.maxToolCalls, 8);
		assert.deepEqual(task.calls, [{ tool: "find_symbol_usage", source: "executed", status: "ok" }]);
		assert.deepEqual(
			task.preparations?.map((p) => p.tool),
			tools.slice(0, 2),
		);
	}
	const priorCalls = prior.calls ?? [];
	assert.deepEqual((task.calls ?? []).slice(0, priorCalls.length), priorCalls);
	const committed = [...first.tools, ...priorCalls.filter((c) => c.source === "executed").map((c) => c.tool)];
	const reads = [
		...sample.tools,
		...(task.calls ?? [])
			.slice(priorCalls.length)
			.filter((c) => c.source === "executed")
			.map((c) => c.tool),
	];
	const { beforeDisk, afterDisk, userCPUTime, systemCPUTime, maxRSS } = resources;
	assert(maxRSS > 0 && userCPUTime >= 0 && systemCPUTime >= 0);
	const timing = recoveryTimes(seed, next);
	let replayMs = 0,
		repeated = 0;
	if (spec.kind === "R1") {
		assert.equal(first.requests, spec.point === "agent_analysis" ? 2 : 0);
		assert.equal(requests, spec.point === "prepared" ? 2 : 0);
		assert(task.attempts.every((a) => a.settlement === "settled" && a.delivery === "sent"));
		const { replayStarted, replayEnded } = sample;
		assert(
			replayStarted &&
				replayEnded &&
				timing.t3 <= replayStarted &&
				replayStarted <= replayEnded &&
				replayEnded <= timing.t4,
		);
		replayMs = role === "A" ? replayEnded - replayStarted : 0;
		assert(sample.extra && prior.evidence);
		assert.deepEqual(sample.extra.prefix, entries.slice(0, prior.evidence.length));
		// Archived replay traces do not carry raw arguments. The worker checks the actual re-read facts
		// against the same frozen prefix before proceeding. Each tool has one query in this fixture.
		const trace = sample.extra.reads;
		assert.deepEqual(
			trace?.map((t) => [t.toolName, t.kind]) ?? [],
			role === "A" ? committed.map((name) => [name, "ok"]) : [],
		);
		assert.deepEqual(
			committed,
			tools.slice(0, prior.evidence?.includes("find_usage") ? 3 : Math.min(2, prior.evidence?.length ?? 0)),
		);
		assert.deepEqual(reads, role === "A" ? tools : tools.slice(committed.length));
		const queries = queryKeys(entries, report);
		const prefix = queryKeys(sample.extra.prefix, { taskId: prior.taskId, ...prior.input });
		assert.deepEqual(
			prefix.map((q) => q.tool),
			committed,
		);
		repeated = queries.filter(
			(q) => reads.includes(q.tool) && prefix.some((prev) => isDeepStrictEqual(q, prev)),
		).length;
		assert.equal(repeated, role === "A" ? committed.length : 0);
	}
	const metrics = {
		repeated,
		necessary: reads.length - repeated,
		receipts: requests,
		pages: sample.pages,
		totalMs: timing.total,
		takeoverMs: timing.takeover,
		schedulingMs: timing.scheduling,
		replayMs,
		cpuMs: (userCPUTime + systemCPUTime) / 1000,
		peakKiB: maxRSS,
		databaseBytes: afterDisk.database - beforeDisk.database,
		walBytes: afterDisk.wal - beforeDisk.wal,
		snapshotBytes: afterDisk.snapshots - beforeDisk.snapshots,
		telemetryBytes: afterDisk.telemetry - beforeDisk.telemetry,
	};
	assert(Object.values(metrics).every(Number.isFinite));
	const facts = structuredClone(entries);
	for (const e of facts) {
		if (e.kind === "read_dependency") e.value.evidence.collectedAt = "";
		if (e.kind === "find_usage") for (const q of e.value.queries) q.collectedAt = "";
	}
	return { before, beforeDisk, after, report, requests, reads, retries: sample.retries, metrics, facts };
}

function queryKeys(
	entries: Evidence[],
	report: Pick<
		AnalysisReport,
		"taskId" | "projectSnapshotRef" | "releaseSnapshotRefs" | "packageName" | "targetVersion"
	>,
) {
	const { taskId, projectSnapshotRef, releaseSnapshotRefs, packageName, targetVersion } = report;
	const scope = { taskId, projectSnapshotRef, releaseSnapshotRefs };
	const [dependency, range, , usage] = entries;
	assert(dependency.kind === "read_dependency");
	assert.equal(dependency.value.projectSnapshotRef, projectSnapshotRef);
	assert.equal(dependency.value.packageName, packageName);
	const keys = [{ ...scope, tool: "read_dependency", args: { packageName } }];
	if (range) {
		assert.equal(range.kind, "load_releases");
		assert.equal(range.value.packageName, packageName);
		assert.equal(range.value.targetVersion, targetVersion);
		assert.deepEqual(
			range.value.releases.map((r) => r.snapshotRef),
			releaseSnapshotRefs,
		);
		const args = { packageName, targetVersion };
		keys.push({ ...scope, tool: "fetch_release_range", args });
	}
	if (usage) {
		assert.equal(usage.kind, "find_usage");
		assert.equal(usage.value.queries.length, 1);
		const [q] = usage.value.queries;
		assert.equal(q.projectSnapshotRef, projectSnapshotRef);
		assert.deepEqual(q.query, { packageName, exportName: "parse", importPath: "example-sdk/legacy" });
		keys.push({ ...scope, tool: "find_symbol_usage", args: q.query });
	}
	return keys;
}

const fields = [
	"totalMs",
	"takeoverMs",
	"schedulingMs",
	"replayMs",
	"cpuMs",
	"peakKiB",
	"databaseBytes",
	"walBytes",
	"snapshotBytes",
	"telemetryBytes",
] as const;
type Costs = ReturnType<typeof branch>["metrics"];

function totals(rows: Costs[]) {
	const sum = (key: keyof Costs) => rows.reduce((n, r) => n + r[key], 0);
	return {
		repeated: sum("repeated"),
		necessary: sum("necessary"),
		receipts: sum("receipts"),
		pages: sum("pages"),
		...Object.fromEntries(fields.map((key) => [key, distribution(rows.map((r) => r[key]))])),
	};
}

export function distribution(values: number[]) {
	const v = values.toSorted((a, b) => a - b);
	const n = v.length;
	return {
		n,
		median: n ? (v[Math.floor((n - 1) / 2)] + v[Math.floor(n / 2)]) / 2 : null,
		p95: n >= 20 ? v[Math.ceil(n * 0.95) - 1] : null,
	};
}

export function summarize(directory: string) {
	const read = (file: string) => readFileSync(join(directory, file), "utf8");
	const planBytes = read("manifest.json"),
		raw = read("observations.jsonl");
	const manifest = JSON.parse(planBytes);
	assert.deepEqual(manifest.cases, cases);
	assert.deepEqual(manifest.fixture, plan.fixtures.B);
	assert.equal(manifest.epoch, plan.epoch);
	assert.equal(manifest.timeoutMsPerChild, plan.timeoutMsPerChild);
	const rows: Observation[] = raw
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	return {
		experimentId: manifest.experimentId as string,
		manifestSha256: createHash("sha256").update(planBytes).digest("hex"),
		observationsSha256: createHash("sha256").update(raw).digest("hex"),
		...score(rows),
	};
}

export function readMetrics(directory: string) {
	const result = summarize(directory);
	assert.deepEqual(
		result,
		JSON.parse(readFileSync(join(directory, "pairs.json"), "utf8")),
		"summary differs from raw observations",
	);
	return result;
}

if (import.meta.main) {
	const {
		values: { dir },
	} = parseArgs({ options: { dir: { type: "string", default: "experiments/week-9-10/recovery/supplement" } } });
	const result = readMetrics(dir);
	console.log(JSON.stringify(result.summary, null, 2));
	if (result.failures.length) {
		console.error(result.failures);
		process.exitCode = 1;
	}
}
