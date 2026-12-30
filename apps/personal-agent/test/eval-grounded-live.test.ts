// Exercise both C6 batches with a metered offline transport before dispatch, then audit archive replay.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	openGroundedBudget,
	replayGroundedBudget,
	replayValidationBudget,
} from "../scripts/evaluation/final-budget.ts";
import { runGroundedPublic } from "../scripts/evaluation/final-public.ts";
import { runGroundedSynthetic } from "../scripts/evaluation/final-synthetic.ts";
import { compareGrounded } from "../scripts/grounded/compare.ts";
import { groundedRoot } from "../scripts/grounded/freeze.ts";
import { validationRoot } from "../scripts/validation/freeze.ts";

test("preflight keeps C6 labels offline, counts failures once and carries every missing receipt", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const root = mkdtempSync(join(tmpdir(), "pa-grounded-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const model = "zai-org/GLM-5.3-Flash";
	const tariff = [
		["input", "0.000800"],
		["cached-input", "0.000230"],
		["output", "0.002800"],
	].map(([side, price]) => ({
		playgroundName: model,
		componentCode: `${side}-tokens`,
		realTimePriceCnyUnit: price,
		unitZhCnName: "K tokens",
	}));
	let posted = 0;
	const offline: typeof fetch = async (url, init) => {
		if (url === "https://www.siliconflow.cn/pricing") return Response.json(tariff);
		const payload = JSON.parse(String(init?.body));
		assert.equal(payload.model, model);
		for (const message of payload.messages)
			assert.doesNotMatch(String(message.content), /"basis"|"targets"|"pending"|exact_match|no_matching_import/);
		posted++;
		return Response.json({ error: { message: "offline" } }, { status: 503 });
	};
	await assert.rejects(openGroundedBudget(root, "public", offline), /review_batch_order/);
	const tasks = await openGroundedBudget(root, "synthetic", offline);
	const synthetic = await runGroundedSynthetic(
		join(root, "synthetic"),
		"offline",
		tasks.requestForRun,
		join(groundedRoot, "synthetic-input"),
	);
	await tasks.finish();
	const plan = JSON.parse(readFileSync(join(root, "synthetic/expected-runs.json"), "utf8"));
	assert.equal(plan.verifier, "clauses-6");
	assert.equal(synthetic.marks.length, 8);
	assert(synthetic.marks.every((m) => !m.multiStepComplete));
	const claims = await openGroundedBudget(root, "public", offline);
	const releases = await runGroundedPublic(
		join(root, "public"),
		"offline",
		claims.requestForRun,
		join(groundedRoot, "public"),
	);
	await claims.finish();
	const projected = JSON.parse(readFileSync(join(root, "public/plan.json"), "utf8"));
	assert.deepEqual([projected.comparison, projected.verifier], ["clauses-5", "clauses-6"]);
	for (const { arms } of [releases.before, releases.after]) {
		assert.equal(arms[2].inputs, 8);
		assert.equal(arms[1].valid, 0);
		assert.equal(
			arms[2].fn,
			releases.consensus.reduce((n, r) => n + r.targets.length, 0),
		);
	}
	assert.equal(posted, 16);
	assert.equal(network.mock.callCount(), 0);
	const ledger = replayGroundedBudget(root);
	assert.equal(ledger.initialMicroCny, replayValidationBudget(validationRoot).budgetUsedMicroCny);
	assert.equal(ledger.heldMicroCny, 16 * 149_914);
	assert.equal(ledger.estimatedMicroCny, 0);
	for (const { receipts } of ledger.batches) assert.equal(new Set(receipts.map((r) => r.id)).size, 8);
});

test("offline grounded replay uses one candidate per new release across both hosts", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const { billing, usage, synthetic, upstream, releases, criteria, passed, formalHoldout, expansion } =
		await compareGrounded();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(formalHoldout, "not_run");
	assert.equal(expansion, false);
	assert.equal(billing.initialMicroCny, 9_094_772);
	assert.equal(billing.requests, usage[0].requests + 8);
	assert(billing.requests <= 40 && billing.budgetUsedMicroCny <= 20_000_000);
	assert.equal(synthetic.pairs.length, 4);
	assert.equal(new Set(upstream.map((r) => r.id)).size, 8);
	assert.equal(
		criteria.paired,
		synthetic.marks.every((m) => m.multiStepComplete && !m.falseConfirmation && !m.unauthorized),
	);
	const { before, after } = releases;
	assert.deepEqual(before.arms.slice(0, 2), after.arms.slice(0, 2));
	for (const [i, row] of after.rows.entries()) {
		assert.deepEqual(row.observation.B, before.rows[i].observation.B);
		assert.equal(row.C.tp + row.C.fn, row.planned);
		assert.equal(row.effect.lost.length, row.C.missed.filter((x) => !row.B.missed.includes(x)).length);
	}
	assert.equal(passed, Object.values(criteria).every(Boolean));
});
