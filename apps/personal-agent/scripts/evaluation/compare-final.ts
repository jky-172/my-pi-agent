// Replay the frozen Flash validation. The paid runner is deliberately outside this import graph.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flashModel } from "../../src/agent/model.ts";
import { replayFinalAgent } from "./final-agent.ts";
import { replayFinalBudget } from "./final-budget.ts";
import { digestFile, finalArchive, previousDigest, verifyFreeze } from "./final-freeze.ts";
import { probeHost } from "./final-probe.ts";
import { replayFinalPublic } from "./final-public.ts";
import { replaySynthetic } from "./final-synthetic.ts";
import { replayFlashAgent } from "./flash-agent.ts";
import { verifyEvidence } from "./score.ts";

type Batch = ReturnType<typeof replayFinalBudget>["batches"][number];
type Freeze = ReturnType<typeof verifyFreeze>;

// Match observations and usage to the actual wire order. Never treat partial stream tokens as settled.
function reconcile(root: string, b: Batch, freeze: Freeze) {
	const { batch, receipts } = b;
	const meta = JSON.parse(readFileSync(join(root, `${batch}-start.json`), "utf8"));
	assert.equal(meta.batch, batch);
	assert.equal(meta.freeze, freeze.digest);
	const reservation = JSON.parse(readFileSync(join(root, "ledger", batch, "reservation.json"), "utf8"));
	assert(freeze.frozenAt <= reservation.checkedAt && reservation.checkedAt <= meta.preparedAt);
	const sources = ["freeze", "budget", batch].map((name) => `final-${name}.ts`);
	assert.deepEqual(
		meta.sources,
		Object.fromEntries(sources.map((file) => [file, previousDigest(`scripts/evaluation/${file}`)])),
	);
	const attempts = readFileSync(join(root, batch, "attempts.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(attempts.length, receipts.length, "Unpaired request");
	const agent = batch !== "public";
	let last = meta.preparedAt;
	for (const [i, r] of receipts.entries()) {
		const row = attempts[i];
		assert(last <= r.time, "Request before freeze or out of order");
		last = r.time;
		assert.equal(r.id, agent ? row.runId : row.id);
		assert.equal(r.attempt, agent ? row.number : 1);
		assert.equal(row.httpStatus ?? null, r.status);
		if (agent) assert.equal(row.delivery, "sent");
		else assert.equal(r.bodySha256, row.bodySha256);
		assert.equal(r.kind === "timeout", agent ? row.status === "timeout" : row.reason === "timeout");
		if (r.kind === "settled") assert.deepEqual(row.usage, r.usage, "Provider usage mismatch");
		else assert(agent ? row.status !== "stop" : row.status === "failed");
	}
	const { receipts: _receipts, ...totals } = b;
	return {
		...totals,
		preparedAt: meta.preparedAt,
		lastRequestAt: last,
		timeouts: receipts.filter((r) => r.kind === "timeout").length,
		structured: receipts.filter((r) => r.structured).length,
		over1024: receipts.filter((r) => (r.usage?.reasoning ?? 0) > 1024).length,
	};
}

type Marks = ReturnType<typeof replaySynthetic>["marks"] | ReturnType<typeof replayFinalAgent>["current"]["marks"];

function pairSteps(marks: Marks) {
	const pairs = marks
		.filter((m) => m.arm === "M0")
		.map((m) => {
			const other = marks.find((n) => m.caseId === n.caseId && n.arm === "M1");
			assert(other);
			return { id: m.caseId, M0: m.strict && m.validSequence, M1: other.strict && other.validSequence };
		});
	const wins = pairs.filter((p) => !p.M0 && p.M1).length;
	const losses = pairs.filter((p) => p.M0 && !p.M1).length;
	return { pairs, wins, losses, ties: pairs.length - wins - losses };
}

/** Verify the evidence inventory, all three score tables, request receipts and shared budget offline. */
export async function compareFinal(root = finalArchive) {
	const files = verifyEvidence(root);
	const freeze = verifyFreeze();
	assert.equal(digestFile(join(root, "freeze.json")), freeze.digest);
	// These fixed inputs are read directly by the original runners, even when verifying an archive copy.
	for (const file of [
		"synthetic-input/inputs.json",
		"synthetic-input/labels.json",
		"public/inputs.json",
		"public/labels.json",
		"public/review-scoped.json",
		"public/review-b.json",
		"public/sources.md",
	]) {
		assert.equal(digestFile(join(root, file)), digestFile(join(finalArchive, file)), file);
	}
	const { batches, ...billing } = replayFinalBudget(root);
	assert.deepEqual(batches.map((b) => b.batch).sort(), ["agent", "public", "synthetic"]);
	assert.equal(billing.initialMicroCny, freeze.previousMicroCny);
	assert.equal(billing.capMicroCny, freeze.capMicroCny);
	const usage = batches.map((b) => reconcile(root, b, freeze));
	for (const [i, row] of usage.entries()) if (i) assert(usage[i - 1].lastRequestAt <= row.preparedAt);
	const repeat = replayFinalAgent(join(root, "agent"));
	const synthetic = replaySynthetic(join(root, "synthetic"));
	const releases = await replayFinalPublic(join(root, "public"));
	const history = replayFlashAgent(join(finalArchive, "../glm-53-flash/agent"));
	const groups = [
		{ cohort: "historical optimized", groups: history.optimized.groups },
		{ cohort: "repeat", groups: repeat.current.groups },
		{ cohort: "new synthetic", groups: synthetic.groups },
	];
	const tasks = groups.flatMap(({ cohort, groups }) =>
		(["M0", "M1"] as const).map((arm) => {
			const g = groups[arm];
			return {
				cohort,
				arm,
				n: g.tasks,
				completed: g.completed,
				strict: g.strict,
				steps: g.multiStepComplete,
				proposed: g.proposed,
				valid: g.valid,
				preferred: g.preferredArguments,
				invalid: g.invalid,
				unauthorized: g.unauthorized,
				requests: g.sent,
				knownTokens: g.usage.tokens?.total ?? null,
				missing: g.usage.missing,
			};
		}),
	);
	const steps = { repeat: pairSteps(repeat.current.marks), synthetic: pairSteps(synthetic.marks) };
	for (const [i, p] of [steps.repeat, steps.synthetic].entries()) {
		const { M0, M1 } = groups[i + 1].groups;
		assert.equal(p.wins - p.losses, M1.multiStepComplete - M0.multiStepComplete);
		const b = batches.find((b) => b.batch === (i === 0 ? "agent" : "synthetic"));
		assert.equal(M0.sent + M1.sent, b?.requests);
	}
	assert.equal(releases.rows.length, batches.find((b) => b.batch === "public")?.requests);
	return {
		model: flashModel,
		files,
		freeze,
		billing,
		usage,
		tasks,
		steps,
		repeat,
		synthetic,
		releases,
		postHocHost: await probeHost(root),
		formalHoldout: "not_run",
	};
}

if (import.meta.main) {
	assert(
		process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"),
		"Usage: compare-final.ts [--json]",
	);
	const result = await compareFinal();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Offline replay", result.model, result.freeze.files, "frozen files,", result.files, "evidence files");
		console.table(result.tasks);
		console.log("Strict multi-step completions by matched pair");
		console.table([...result.steps.repeat.pairs, ...result.steps.synthetic.pairs]);
		console.log("New public releases, provisional AI labels, P03 pending");
		console.table(result.releases.primary.arms);
		console.log("Host false rejections", result.releases.primary.lost, "formal holdout", result.formalHoldout);
		console.log("Offline host probe using labels, separate from model results");
		console.table(
			result.postHocHost.synthetic.map(({ line, sentence }) => ({
				id: line.id,
				line: line.retained,
				sentence: sentence?.retained ?? null,
			})),
		);
		console.table(
			result.usage.map(
				({ batch, requests, knownRequests, timeouts, knownTokens, estimatedMicroCny, heldMicroCny }) => ({
					batch,
					requests,
					knownRequests,
					timeouts,
					knownTokens,
					estimatedMicroCny,
					heldMicroCny,
				}),
			),
		);
		console.log("Budget in micro-CNY, including prior holds", result.billing);
	}
}
