// Run both independent sampling plans through the ordinary host with a failing offline transport.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { finalArchive } from "../scripts/evaluation/final-freeze.ts";
import { runValidationPublic } from "../scripts/evaluation/final-public.ts";
import { runValidationSynthetic } from "../scripts/evaluation/final-synthetic.ts";
import { reviewRoot } from "../scripts/evaluation/review-freeze.ts";
import { compareValidation } from "../scripts/validation/compare.ts";
import { diagnose } from "../scripts/validation/diagnose.ts";
import { validationRoot } from "../scripts/validation/freeze.ts";

function isolated(t: TestContext) {
	const external = t.mock.method(globalThis, "fetch", () => {
		throw new Error("no network allowed");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-validation-preflight-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const sent: string[] = [];
	const requestForRun =
		(id: string): typeof fetch =>
		async (_url, init) => {
			const { messages, model } = JSON.parse(String(init?.body));
			assert.equal(model, "zai-org/GLM-5.3-Flash");
			for (const message of messages)
				assert.doesNotMatch(String(message.content), /"basis"|"targets"|"pending"|exact_match|no_matching_import/);
			sent.push(id);
			return Response.json({ error: { message: "offline" } }, { status: 503 });
		};
	const check = () => {
		assert.equal(external.mock.callCount(), 0);
		assert.equal(sent.length, 8);
		assert.equal(new Set(sent).size, 8);
	};
	return { dir: join(root, "batch"), requestForRun, check };
}

test("synthetic projects do not overlap and failures are counted once per arm", async (t) => {
	const { dir, requestForRun, check } = isolated(t);
	const read = (root: string) => JSON.parse(readFileSync(join(root, "synthetic-input/inputs.json"), "utf8"));
	const all = [...read(finalArchive), ...read(reviewRoot), ...read(validationRoot)];
	for (const key of ["projectId", "packageName", "source", "file"])
		assert.equal(new Set(all.map((r) => r[key])).size, 12, key);
	for (const key of ["repository", "releaseId", "rawBody"])
		assert.equal(new Set(all.map((r) => r.release[key])).size, 12, key);
	const batch = await runValidationSynthetic(dir, "offline", requestForRun, join(validationRoot, "synthetic-input"));
	const plan = JSON.parse(readFileSync(join(dir, "expected-runs.json"), "utf8"));
	assert.equal(plan.verifier, "clauses-5");
	check();
	assert.equal(batch.marks.length, 8);
	assert(batch.marks.every((m) => !m.multiStepComplete));
});

test("public release and label validation precedes inference and failed responses remain in the denominator", async (t) => {
	const { dir, requestForRun, check } = isolated(t);
	const batch = await runValidationPublic(dir, "offline", requestForRun, join(validationRoot, "public"));
	check();
	for (const { arms } of [batch.before, batch.after]) {
		assert.equal(arms[1].valid, 0);
		assert.equal(arms[2].inputs, 8);
		assert.equal(
			arms[2].fn,
			batch.consensus.reduce((n, r) => n + r.targets.length, 0),
		);
	}
});

test("archived C5 results bind every proposal to a label, receipt and immutable input without network", async (t) => {
	const external = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
	const { billing, usage, synthetic, upstream, releases, criteria, passed, formalHoldout, expansion } =
		await compareValidation();
	assert.equal(external.mock.callCount(), 0);
	assert.equal(formalHoldout, "not_run");
	assert.equal(expansion, false);
	assert.equal(billing.initialMicroCny, 8_865_429);
	assert.equal(billing.budgetUsedMicroCny, billing.initialMicroCny + billing.estimatedMicroCny + billing.heldMicroCny);
	assert(billing.budgetUsedMicroCny <= 20_000_000);
	assert.equal(billing.requests, usage[0].requests + 8);
	assert.deepEqual(
		synthetic.pairs.map((p) => p.id),
		["S1", "S2", "S3", "S4"],
	);
	assert.equal(new Set(upstream.map((r) => r.id)).size, 8);
	assert.equal(
		criteria.paired,
		synthetic.marks.every((m) => m.multiStepComplete && !m.falseConfirmation && !m.unauthorized),
	);
	const { before, after, consensus, sensitivity } = releases;
	assert.deepEqual(
		consensus.flatMap((r) => r.pending),
		[{ releaseId: 108406737, line: 10, column: 3 }],
	);
	assert.equal(
		consensus.reduce((n, r) => n + r.targets.length, 0),
		6,
	);
	assert.deepEqual(before.arms.slice(0, 2), after.arms.slice(0, 2));
	for (const [i, row] of after.rows.entries()) {
		assert.deepEqual(row.observation.B, before.rows[i].observation.B);
		assert.equal(row.C.tp + row.C.fn, row.planned);
		assert.equal(row.effect.lost.length, row.C.missed.filter((x) => !row.B.missed.includes(x)).length);
	}
	for (const [summary, expected] of [
		[sensitivity.first, 7],
		[sensitivity.second, 6],
	] as const) {
		for (const arm of summary.arms) {
			assert.equal(arm.tp + arm.fn, expected);
			assert.equal(arm.negatives, 3);
		}
	}
	assert.equal(passed, Object.values(criteria).every(Boolean));
});

test("parser diagnostics show original source spans before model matching", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected request"));
	const entries = diagnose();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(new Set(entries.map((r) => r.id)).size, 12);
	const inputs = ["synthetic-input", "public"].flatMap((group) =>
		JSON.parse(readFileSync(join(validationRoot, group, "inputs.json"), "utf8")),
	);
	for (const [i, row] of entries.entries()) {
		assert.equal(row.id, inputs[i].id);
		const { rawBody, releaseId } = inputs[i].release;
		for (const claim of [...row.c4, ...row.c5]) {
			assert.equal(claim.releaseId, releaseId);
			assert(claim.source);
			assert(
				rawBody
					.split(/\r?\n/)
					[claim.source.line - 1].slice(claim.source.column - 1)
					.startsWith(claim.quote),
			);
		}
	}
	assert(entries.some((r) => r.c5.length));
});

test("editing an archived response after the experiment invalidates replay", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pa-validation-copy-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	cpSync(validationRoot, root, { recursive: true });
	appendFileSync(join(root, "public/attempts.jsonl"), "\n");
	await assert.rejects(compareValidation(root), /Archive drift: public\/attempts.jsonl/);
});
