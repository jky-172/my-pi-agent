// Reconstruct business fields first. Checksums alone cannot validate a location or a verdict.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tokenTotals } from "../../src/agent/budget.ts";
import type { ReviewState } from "../../src/agent/location-review.ts";
import { safeRead } from "../../src/tools/project.ts";
import { authorize, buildPlans, type Prepared } from "./ab-plan.ts";
import { report } from "./ab-result.ts";
import { type Receipt, storeOnce } from "./ab-session.ts";
import { retestReview } from "./comparison.ts";
import { base } from "./inputs.ts";
import { type Grant, hash, retest } from "./projects.ts";
import { replay } from "./recompute.ts";
import type { Run } from "./session.ts";
import { checksums } from "./static.ts";

export function verifyTask(dir: string, p: Prepared, allowed: Grant[]) {
	const { task, jobs } = p.prediction;
	const { grant } = authorize(task, allowed);
	assert.deepEqual(p.prediction.grant, grant);
	const names = jobs.map((j) => `${task}-${j.label}.json`);
	const raw = names.map((n) => safeRead(dir, n));
	const receipts: Receipt[] = raw.map((s) => JSON.parse(s));
	const result = report(p, receipts);
	const settlement = { task, receipts: raw.map(hash) };
	const published = `${task}.json`;
	assert.deepEqual(JSON.parse(safeRead(dir, published)), { settlement, result }, "report_mismatch");
	const trace = receipts.map((r, i) => ({
		task,
		runId: r.runId,
		label: r.label,
		input: r.input,
		receipt: names[i],
		sha256: settlement.receipts[i],
		issue: r.issue,
		elapsedMs: r.elapsedMs,
	}));
	const ms = (phases: string[]) =>
		receipts
			.flatMap((r) => r.rows)
			.filter((r) => phases.includes(r.phase))
			.reduce((sum, v) => sum + v.elapsedMs, 0);
	const cost = {
		task,
		installMs: ms(["install"]),
		treeMs: ms(["tree"]),
		checkMs: ms(["test", "load", "call", "probe", "lint"]),
		elapsedMs: receipts.reduce((s, r) => s + r.elapsedMs, 0),
		diskBytes: receipts.map((r) => r.diskBytes),
		receiptBytes: raw.reduce((s, v) => s + Buffer.byteLength(v), 0),
		modelRequests: 0,
		inputTokens: 0,
		outputTokens: 0,
		modelMs: 0,
		modelCny: 0,
	};
	return { result, trace, cost, files: [...names, published, `inputs/${grant.projectId}.json`] };
}

async function history(allowed: Grant[]) {
	const parent = join(base, "days-6-8"),
		dir = join(base, "tool-recovery");
	await retestReview("unused", parent, dir, allowed, "verify");
	const archive = join(base, retest.archive);
	const compared = await replay(archive, retest.analysisId, allowed, "compare");
	assert(compared.status === "compared" && compared.claims);
	const file = `live/${retest.analysisId}/run.json`;
	const data: Run = JSON.parse(safeRead(archive, file));
	assert(data.journal && data.range && data.dependency);
	const { attempts } = data.journal;
	const input = attempts.reduce((s, a) => s + (a.usage?.input ?? 0), 0);
	const output = attempts.reduce((s, a) => s + (a.usage?.output ?? 0), 0);
	assert(attempts.every((t) => t.usage && !t.usage.cachedInput && t.delivery === "sent"));
	const notes = {
		id: retest.analysisId,
		project: data.binding.grant,
		ref: compared.projectSnapshotRef,
		installed: data.dependency.installedVersion,
		source: `${retest.archive}/${file}`,
		proposal: compared.proposalDigest,
		requests: attempts.length,
		input,
		output,
		estimatedCny: (input * 8 + output * 28) / 1e7,
		claims: compared.claims.map((c) => ({ release: c.snapshotRef, line: c.line, after: c.after })),
	};
	const location = (folder: string, id: string) => {
		const raw = safeRead(folder, `${id}.json`);
		const { state }: { state: ReviewState } = JSON.parse(raw);
		const tokens = tokenTotals(state.journal.attempts);
		const estimatedMicroCny = state.journal.attempts.reduce((sum, t) => {
			assert(t.usage && !t.usage.cachedInput);
			return sum + Math.ceil((t.usage.input * 8 + t.usage.output * 28) / 10);
		}, 0);
		return {
			id,
			tokens,
			estimatedMicroCny,
			elapsedMs: state.elapsedMs,
			source: `${folder === dir ? "tool-recovery" : "days-6-8"}/${id}.json`,
			hash: hash(raw),
			project: state.journal.facts.scope,
			seal: state.seal,
			final: state.final ?? null,
			stop: state.stop ?? null,
			requests: state.journal.attempts.length,
		};
	};
	return {
		notes,
		locations: [
			location(parent, "api-study-live-js-wacz"),
			location(parent, "api-study-live-setup-go"),
			location(dir, "api-setup-go-review-2"),
		],
	};
}

type Timing = { task: string; replayMs: number };
export async function replayBatch(dir: string, allowed: Grant[], mode: "seal" | "verify") {
	const start = performance.now();
	const plans = await buildPlans(dir, allowed);
	assert.deepEqual(
		JSON.parse(safeRead(dir, "manifest.json")),
		plans.map((p) => p.prediction),
		"prediction_changed",
	);
	const prior = await history(allowed);
	const sharedMs = performance.now() - start;
	const timing: Timing[] = [];
	const perClient = plans.map((p) => {
		const t = performance.now();
		const { task, origin, grant, from, to } = p.prediction;
		const item = verifyTask(dir, p, allowed);
		const locations = prior.locations.filter((l) => l.project.projectId === grant.projectId);
		for (const l of locations) {
			assert(
				origin &&
					l.project.projectSnapshotRef === origin.projectSnapshotRef &&
					l.project.packageName === grant.packageName &&
					l.project.targetVersion === to,
				"history_conflict",
			);
		}
		const notes = prior.notes.project.projectId === grant.projectId ? prior.notes : null;
		if (notes) {
			assert.deepEqual(notes.project, grant);
			assert(notes.ref === origin?.projectSnapshotRef && from === notes.installed);
		}
		timing.push({ task, replayMs: performance.now() - t });
		return {
			...item,
			detail: {
				...item.result,
				from,
				to,
				input: p.prediction.input,
				locations: locations.map((l) => l.id),
				releaseReview: notes?.id ?? null,
			},
		};
	});
	const evidence = { schema: "observed-1", history: prior, results: perClient.map((v) => v.detail) };
	const trace = `${perClient
		.flatMap((v) => v.trace)
		.map((r) => JSON.stringify(r))
		.join("\n")}\n`;
	const prefetch: {
		name: string;
		cold: { ms: number; artifacts: number; coldObjects: number };
		warm: { ms: number; coldObjects: number };
		metadata: number;
		archives: number;
	}[] = JSON.parse(safeRead(dir, "prefetch.json"));
	const costs = perClient.map((v, i) => {
		const s = prefetch[i];
		assert.equal(s.name, plans[i].prediction.grant.projectId);
		assert(s.cold.coldObjects === s.cold.artifacts && s.warm.coldObjects === 0);
		return {
			...v.cost,
			coldMs: s.cold.ms,
			warmMs: s.warm.ms,
			coldResources: s.archives + s.metadata + s.cold.artifacts,
			networkAttempts: null,
		};
	});
	const names = [
		"manifest.json",
		"evidence.json",
		"trace.jsonl",
		"recovery.json",
		"costs.json",
		"prefetch.json",
		"attempts/ab-js-wacz.json",
		"attempts/ab-checkout.json",
		...perClient.flatMap((v) => v.files),
	];
	if (mode === "seal") {
		storeOnce(dir, "evidence.json", `${JSON.stringify(evidence, null, 2)}\n`);
		storeOnce(dir, "trace.jsonl", trace);
		if (existsSync(join(dir, "costs.json")))
			assert.deepEqual(JSON.parse(safeRead(dir, "costs.json")).costs, costs, "cost_mismatch");
		else storeOnce(dir, "costs.json", `${JSON.stringify({ sharedMs, timing, costs }, null, 2)}\n`);
		storeOnce(dir, "checksums.json", `${JSON.stringify(checksums(dir, names), null, 2)}\n`);
	} else {
		assert.deepEqual(JSON.parse(safeRead(dir, "evidence.json")), evidence, "evidence_mismatch");
		assert.equal(safeRead(dir, "trace.jsonl"), trace, "trace_mismatch");
		assert.deepEqual(JSON.parse(safeRead(dir, "costs.json")).costs, costs, "cost_mismatch");
		assert.deepEqual(JSON.parse(safeRead(dir, "checksums.json")), checksums(dir, names), "digest_mismatch");
	}
	const faults: {
		restarts: {
			point: string;
			events: string[];
			starts: number;
			reports: number;
			settlements: number;
			before: { completed: number };
			after: { completed: number };
			probes: string[];
		}[];
	} = JSON.parse(safeRead(dir, "recovery.json"));
	for (const scenario of faults.restarts) {
		const started = scenario.events.filter((e) => e.startsWith("start:"));
		assert.equal(started.length, scenario.starts);
		assert.equal(new Set(started).size, started.length);
		assert.equal(scenario.settlements, scenario.events.filter((e) => e.startsWith("settled:")).length);
		assert(scenario.settlements === scenario.reports && scenario.settlements <= 1);
	}
	return {
		results: evidence.results.map((r, i) => ({
			task: r.task,
			from: r.from,
			to: r.to,
			usage: r.sites.length
				? plans[i].prediction.ranked
						.filter((l) => l.group === "production" && l.kind !== "member")
						.map(
							(l) =>
								`${l.file}:${l.line}:${l.column} ${l.kind} ${l.localName}${l.members.map((m) => `.${m}`).join("")}`,
						)
				: r.configRef,
			logs: r.runs.map((s) => ({
				receipt: s.log,
				state: s.state,
				tests: s.executed,
				failedStage: s.exit.find(([, code]) => code !== 0)?.[0],
			})),
			execution: r.execution,
			history: [r.releaseReview, ...r.locations].filter(Boolean),
		})),
		recovery: faults.restarts.map((s) => ({
			fault: s.point,
			before: s.before.completed,
			after: s.after.completed,
			starts: s.starts,
			reports: s.reports,
			settlements: s.settlements,
			resumes: s.probes,
		})),
	};
}
