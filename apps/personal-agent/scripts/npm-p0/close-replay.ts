// Bind the WSL phase ledger to the original commands and compare it with the independent host trace.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../src/tools/project.ts";
import { allowedProjects, archive, type Job, type Prepared } from "./ab-plan.ts";
import { verifyTask } from "./ab-replay.ts";
import { type Receipt, storeOnce } from "./ab-session.ts";
import { checkRuns } from "./close-checks.ts";
import { bindOnline, packageFiles } from "./close-online.ts";
import { type Active, type Audit, dir, prepareTask } from "./close-paired.ts";
import { closeGrant, hash } from "./projects.ts";

export function verifyLedger(p: Prepared, receipts: Receipt[], ledger: Audit[]) {
	const ids = p.prediction.jobs.map((j) => j.runId);
	assert.deepEqual(
		ledger.map((a) => a.runId),
		ids,
		"ledger_binding",
	);
	assert.deepEqual(
		receipts.map((r) => r.runId),
		ids,
	);
	for (const [i, { events }] of ledger.entries()) {
		const rows = receipts[i].rows.filter((r) => r.id === receipts[i].label);
		assert(rows.length && !receipts[i].issue, "incomplete_trial");
		const expected = ["accepted", "start", ...rows.flatMap(() => ["phase", "exit"]), "finish"];
		assert.deepEqual(
			events.map((e) => e.event),
			expected,
			"extra_or_missing_start",
		);
		assert(
			events.every((e, j) => Number.isSafeInteger(e.at) && (!j || events[j - 1].at <= e.at)),
			"phase_time",
		);
		for (const [j, row] of rows.entries()) {
			const begin = events[2 + j * 2],
				end = events[3 + j * 2];
			assert(
				begin.event === "phase" &&
					end.event === "exit" &&
					begin.phase === row.phase &&
					end.phase === row.phase &&
					end.code === row.exit,
				"execution_mismatch",
			);
		}
	}
}

type State = { requests: string[]; completed: number; settlement: string | null };
type Resume = { state: State; report: string; mtimeMs: number; elapsedMs: number; exit: number };
type Recovery = {
	task: string;
	trace: string;
	before: State;
	first: { exit: number; elapsedMs: number };
	resumes: Resume[];
};
type HostEvent = {
	at: number;
	event: string;
	runId: string;
	kind?: string;
	exit?: number;
	active?: Active;
	report?: boolean;
	elapsedMs?: number;
};
export function verifyRestart(batch: Job[], ledger: Audit[], trace: string, record: Recovery, digest: string) {
	const ids = batch.map((j) => j.runId);
	const b1 = batch[1].runId;
	const events: HostEvent[] = trace
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(hash(trace), record.trace);
	assert.equal(record.task, batch[0].task);
	assert(events.every((e, i) => Number.isSafeInteger(e.at) && (!i || events[i - 1].at <= e.at)));
	for (const event of ["requested", "submit", "received"])
		assert.deepEqual(
			events.filter((e) => e.event === event).map((e) => e.runId),
			ids,
			"host_count",
		);
	assert.equal(events.filter((e) => e.event === "settled").length, 1);
	const split = events.findIndex((e) => e.event === "after_exit");
	const before = events[split - 1],
		after = events[split];
	assert(
		before?.event === "query" && before.kind === "running" && before.runId === b1 && before.active,
		"no_live_process",
	);
	assert(
		after.runId === b1 && after.exit === 73 && record.first.exit === 73 && record.first.elapsedMs === after.elapsedMs,
	);
	assert.deepEqual(
		events
			.slice(0, split)
			.filter((e) => e.event === "received")
			.map((e) => e.runId),
		ids.slice(0, 1),
	);
	const { pid, startTicks, boot, at } = before.active;
	assert(pid > 1 && startTicks > 0 && boot.length > 0);
	const service = ledger[1].events;
	const phase = service.find((e, i) => e.event === "phase" && e.at <= at && service[i + 1].at >= at);
	assert(phase?.event === "phase", "outside_running_phase");
	if (after.kind === "running") {
		assert(
			after.active &&
				after.active.pid === pid &&
				after.active.startTicks === startTicks &&
				after.active.boot === boot &&
				after.active.at > at,
			"process_changed",
		);
		assert(after.active.at <= service[service.length - 1].at);
	} else assert.equal(after.kind, "done");
	assert.deepEqual(record.before, { requests: ids.slice(0, 2), completed: 1, settlement: null });
	const durable = events[split + 1];
	assert.deepEqual(durable, { at: durable.at, event: "durable", ...record.before, report: false });
	const query = events[split + 2];
	assert(
		query.event === "query" && query.runId === b1 && ["done", "running"].includes(query.kind ?? ""),
		"missing_resume_query",
	);
	assert.equal(record.resumes.length, 2);
	const resumed = events.filter((e) => e.event === "resumed");
	assert.equal(resumed.length, 2);
	assert.deepEqual(events.slice(-2), resumed, "activity_on_second_resume");
	for (const [i, state] of record.resumes.entries()) {
		assert.equal(state.exit, 0);
		assert.deepEqual(state.state, { requests: ids, completed: 4, settlement: record.task });
		assert.equal(state.report, digest);
		assert.equal(state.mtimeMs, record.resumes[0].mtimeMs);
		assert.deepEqual(resumed[i], { event: "resumed", at: resumed[i].at, ...state });
	}
	const starts = ledger.flatMap((a) => a.events.filter((e) => e.event === "start"));
	const prior = starts.filter((e) => e.at <= at);
	assert.equal(prior.length, 2);
	return {
		task: record.task,
		pid,
		startTicks,
		phase: phase.phase,
		afterExit: after.kind,
		resumeQuery: query.kind,
		starts: [prior.length, starts.length],
		completed: [record.before.completed, ...record.resumes.map((r) => r.state.completed)],
		reports: new Set(record.resumes.map((r) => r.report)).size,
		settlements: events.filter((e) => e.event === "settled").length,
		resumeMs: record.resumes.map((r) => r.elapsedMs),
	};
}

export function checkTask(p: Prepared) {
	const { task, jobs, from, to } = p.prediction;
	const item = verifyTask(dir, p, allowedProjects);
	const receipts: Receipt[] = item.trace.map((row) => JSON.parse(safeRead(dir, row.receipt)));
	assert.deepEqual(JSON.parse(safeRead(dir, `${task}-plan.json`)), p.prediction, "prediction_drift");
	const ledger: Audit[] = JSON.parse(safeRead(dir, `${task}-audit.json`));
	verifyLedger(p, receipts, ledger);
	const detail = checkRuns(p, receipts);
	const names = [...item.trace.map((t) => t.receipt), `${task}.json`, `${task}-audit.json`, `${task}-plan.json`];
	let recovery = null;
	if (p.prediction.check === "esm") {
		const [trace, record] = task.startsWith("flight-")
			? ["flight.jsonl", "flight.json"]
			: ["interruption.jsonl", "recovery.json"];
		names.push(trace, record);
		recovery = verifyRestart(
			jobs,
			ledger,
			safeRead(dir, trace),
			JSON.parse(safeRead(dir, record)),
			hash(safeRead(dir, `${task}.json`)),
		);
	}
	return {
		evidence: { ...detail, from, to, recovery },
		names,
		cost: item.cost,
		trace: item.trace,
		accepted: ledger[0].events[0].at,
	};
}

export async function closeout(mode: "seal" | "replay") {
	const began = performance.now();
	assert.equal(
		hash(safeRead(archive, "checksums.json")),
		"8f079e6df5c97e1c712d26c4f4a326c1a7aec1fccd5c664ec63af87549bb1288",
	);
	const names = [...packageFiles];
	for (const prefix of ["cache/", "cache/attempts/"])
		for (const file of ["seed.json", "packument.json.gz", "probe.json"]) names.push(prefix + file);
	names.push("cache/report.md");
	for (const prefix of ["", "retry/"]) {
		const folder = `${prefix}live/${closeGrant.analysisId}/`;
		const sums = JSON.parse(safeRead(dir, `${folder}checksums.json`));
		names.push(`${folder}checksums.json`, ...Object.keys(sums).map((n) => folder + n));
	}
	const onlinePlan = await prepareTask(closeGrant.analysisId);
	const online = await bindOnline(onlinePlan);
	const live = checkTask(onlinePlan);
	assert(
		online.lastResponse &&
			Date.parse(online.lastResponse) <= Date.parse(online.finishedAt) &&
			Date.parse(online.finishedAt) < live.accepted,
		"prediction_after_trial",
	);
	const tasks = [
		checkTask(await prepareTask("close-js-wacz")),
		live,
		checkTask(await prepareTask("close-checkout")),
		checkTask(await prepareTask("flight-js-wacz")),
	];
	assert(tasks[3].evidence.recovery?.afterExit === "running", "survival_unconfirmed");
	const costs = tasks.map((t) =>
		t === live
			? {
					...t.cost,
					modelRequests: online.requests,
					inputTokens: online.inputTokens,
					outputTokens: online.outputTokens,
					modelMs: online.modelMs,
					modelCny: online.estimatedCny,
				}
			: t.cost,
	);
	const evidence = { online, results: tasks.map((t) => t.evidence) };
	const trace = `${tasks
		.flatMap((t) => t.trace)
		.map((t) => JSON.stringify(t))
		.join("\n")}\n`;
	names.push(...tasks.flatMap((t) => t.names), "evidence.json", "costs.json", "trace.jsonl");
	const documents: Record<string, string> = {
		"evidence.json": `${JSON.stringify(evidence, null, 2)}\n`,
		"costs.json": `${JSON.stringify(costs, null, 2)}\n`,
		"trace.jsonl": trace,
	};
	for (const [name, value] of Object.entries(documents)) {
		if (mode === "seal") storeOnce(dir, name, value);
		assert.equal(hash(safeRead(dir, name)), hash(value), "replay_mismatch");
	}
	const sums = Object.fromEntries(
		names.sort().map((n) => [n, hash(n.endsWith(".gz") ? readFileSync(join(dir, n)) : safeRead(dir, n))]),
	);
	if (mode === "seal") storeOnce(dir, "checksums.json", `${JSON.stringify(sums, null, 2)}\n`);
	assert.deepEqual(JSON.parse(safeRead(dir, "checksums.json")), sums, "digest_mismatch");
	return {
		files: names.length,
		replayMs: Math.round(performance.now() - began),
		online,
		results: tasks.map(({ evidence: e }) => ({
			task: e.task,
			from: e.from,
			to: e.to,
			execution: e.execution,
			runs: e.runs.map((r) => (r.kind === "install" ? r.code : r.kind)),
			recovery: e.recovery,
		})),
	};
}
