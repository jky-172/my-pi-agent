// Independently reconcile the sealed week 7/8 matrices, the new R0 matrix and the isolated F03 demo.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkFrozen, checkSingle } from "./assertions.ts";
import { distribution } from "./metrics.ts";
import { recoveryTimes } from "./process.ts";
import { plan, type Run, type Scenario } from "./protocol.ts";

type Batch = { experimentId: string; plan: typeof plan; planned: number; group: string };
type Manifest = Batch & { cases: Scenario[]; runs: string[] };
type Archive = Batch & { runs: Run[] };

export function readRecoveryHistory() {
	const week7 = verify("reliability/regression", "3a8f86e89cc95af743ff9183a0f3b5e700b5d96442a162e7c74f2cf66cea48a1");
	const week8 = verify("delivery/regression", "0c90131a85730cc8919390496661d454148a7d11865646c4b81852591bb3fef5");
	const r0 = verify("week-9-10/recovery/r0", "4118132c15f27dd493e95b6fd2a0b3b21f09c1ed523ec758b76d7a86ab093f7f");
	const f03 = verify("week-9-10/recovery/f03", "c2cd1807ced77414fd6b73fbb75f085fe0ca3206d2804ac89ff9d9914032c99c");
	return { week7, week8, r0, f03 };
}

function verify(path: string, expected: string) {
	const dir = join(import.meta.dirname, "../../experiments", path);
	const manifest: Manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
	const bytes = readFileSync(join(dir, "results.json"));
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	assert.equal(sha256, expected, path);
	const { experimentId, planned, runs, group, plan: stored }: Archive = JSON.parse(bytes.toString("utf8"));
	assert.equal(experimentId, manifest.experimentId);
	assert.equal(group, manifest.group);
	assert.equal(planned, manifest.planned);
	assert.equal(runs.length, planned);
	assert.equal(new Set(manifest.runs).size, planned);
	assert.deepEqual(stored, manifest.plan);
	assert.deepEqual(stored, plan);
	assert.deepEqual(
		runs.map((r) => r.runId),
		manifest.runs,
	);
	assert.deepEqual(
		runs.map(({ scenario, faultPoint, fixtureId, category, expected }) => ({
			scenario,
			faultPoint,
			fixtureId,
			category,
			expected,
		})),
		manifest.cases,
	);
	const counts = { recovery: 0, stop: 0, control: 0, normal: 0 };
	let kills = 0,
		tasks = 0,
		reports = 0,
		notices = 0,
		receipts = 0,
		baselineReceipts = 0,
		repeatedA = 0,
		repeatedB = 0,
		slowerB = 0;
	const durations: number[] = [];
	const [normal] = runs;
	const baseline = normal.category === "normal" ? normal.attempts[0].sample?.requests : 2;
	assert.equal(baseline, 2);
	for (const row of runs) {
		assert.equal(row.status, "passed");
		assert.equal(row.manual, 0);
		assert(row.attempts.length && row.attempts.every((a) => a.pid && !a.timeout));
		for (const attempt of row.attempts) {
			if (!attempt.hit) continue;
			assert.equal(attempt.signal, "SIGKILL");
			assert.equal(attempt.code, null);
			kills++;
		}
		counts[row.category]++;
		const main = row.attempts.filter(
			(a) => ["start", "interrupt", "recover"].includes(a.role) || a.pid === row.details?.winner,
		);
		const last = main.at(-1);
		const after = last?.sample?.after;
		assert(last && after);
		tasks += after.tasks.length;
		reports += after.tasks.filter((t) => t.report).length;
		notices += after.inbox.filter((n) => n.kind === "notify").length;
		if (row.category !== "recovery") continue;
		const seed = main[0];
		assert(seed.hit);
		const timing = recoveryTimes(seed, last);
		assert.deepEqual(timing, row.details?.timing);
		durations.push(timing.total);
		receipts += main.reduce((total, a) => total + (a.sample?.requests ?? 0), 0);
		baselineReceipts += after.tasks.filter((t) => t.input.agent).length * baseline;
		if (row.scenario !== "F07") continue;
		const a = row.attempts.find((t) => t.role === "replay");
		const b = last.sample;
		assert(seed.sample && a?.sample?.after && b?.before);
		assert.deepEqual(a.sample.before, b.before);
		assert.deepEqual(a.sample.extra?.report, b.extra?.report);
		assert.deepEqual(a.sample.after.inbox, after.inbox);
		const prior = b.before.tasks[0].calls ?? [];
		const committed = [...seed.sample.tools, ...prior.filter((c) => c.source === "executed").map((c) => c.tool)];
		const extra = a.sample.extra?.reads;
		// The archived F07 wire format stores one query per tool on a fixed fixture.
		assert(Array.isArray(extra));
		assert.deepEqual(
			extra.map((item) => item.toolName),
			committed,
		);
		repeatedA += extra.length;
		const resumed = [
			...b.tools,
			...(after.tasks[0].calls ?? [])
				.slice(prior.length)
				.filter((c) => c.source === "executed")
				.map((c) => c.tool),
		];
		repeatedB += resumed.filter((tool) => committed.includes(tool)).length;
		if (timing.total > recoveryTimes(seed, a).total) slowerB++;
	}
	const example = group === "walkthrough" ? walkthrough(normal) : null;
	if (example) assert.deepEqual([planned, kills], [1, 1]);
	else {
		assert.equal(group, "all");
		assert.deepEqual(counts, { recovery: 45, stop: 11, control: 4, normal: 1 });
		assert.deepEqual([planned, kills, repeatedA, repeatedB], [61, 53, 13, 0]);
	}
	return {
		experimentId,
		sha256,
		planned,
		passed: runs.length,
		...counts,
		kills,
		totalMs: distribution(durations),
		repeatedA,
		repeatedB,
		slowerB,
		tasks,
		reports,
		notices,
		receipts,
		baselineReceipts,
		example,
	};
}

function walkthrough(row: Run) {
	const [start, recovery] = row.attempts;
	assert.equal(row.scenario, "F03");
	assert.equal(start.sample?.boundary?.point, "report_drafted");
	const sample = recovery.sample;
	assert(sample?.before && sample.after);
	assert.equal(sample.before.scheduling, "paused");
	checkSingle(row, sample.before, "finalize");
	checkSingle(row, sample.after);
	checkFrozen(sample.before, sample.after);
	assert.deepEqual(
		sample.phases.filter((p) => p.kind === "phase_started").map((p) => p.phase),
		["finalize"],
	);
	assert.deepEqual(sample.tools, []);
	assert.deepEqual(sample.before.tasks[0].calls, sample.after.tasks[0].calls);
	assert.equal(sample.requests, 0);
	assert.deepEqual(
		sample.scans.map((s) => [s.duplicates, s.created.length]),
		[[1, 0]],
	);
	const [task] = sample.before.tasks;
	return {
		taskId: task.taskId,
		checkpoint: task.checkpoint,
		evidence: task.evidence?.length,
		addedTools: sample.tools.length,
		addedRequests: sample.requests,
		duplicateEvents: sample.scans[0].duplicates,
	};
}

if (import.meta.main) console.log(JSON.stringify(readRecoveryHistory(), null, 2));
