import assert from "node:assert/strict";
import { test } from "node:test";
import { blind, joinReview, verified } from "../scripts/npm-p0/week3-context/audit.ts";
import { planned } from "../scripts/npm-p0/week3-context/dispatch.ts";
import { replay } from "../scripts/npm-p0/week3-context/replay.ts";
import { rankRequest } from "../scripts/npm-p0/week3-repair/ranking.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const b = await blind();
test("distinct downstream projects each receive just the original reranker request", async () => {
	const { manifest, items } = await planned(b.summary.anchor);
	assert.equal(items.length, 12);
	assert.equal(manifest.exclude.packages.length, 24);
	assert.equal(manifest.exclude.repositories.length, 24);
	for (const row of items) {
		assert.equal(row.slots.length, 1);
		assert.deepEqual(row.slots[0].request, rankRequest(row.item, p, "rerank", []));
	}
	assert.equal(b.summary.originals + b.summary.failures.length, 12);
	assert(
		b.summary.ledger.attempts <= 12 && b.summary.ledger.estimatedMicroCny + b.summary.ledger.heldMicroCny <= 1800000,
	);
	await assert.rejects(planned("0".repeat(64)), /plan_changed/);
});
test("a blind packet contains only ticket, raw parsed answer and model-visible evidence", async () => {
	const { questions, sheet } = JSON.parse(b.worksheet);
	assert.equal(sheet, b.summary.sheet);
	assert.equal(questions.length, b.predictions.length);
	for (const [i, row] of b.predictions.entries()) {
		assert.deepEqual(Object.keys(questions[i]).sort(), ["choice", "input", "system", "ticket"]);
		assert.equal(questions[i].ticket, row.ticket);
		assert.deepEqual(questions[i].choice, row.choice);
		assert.deepEqual(questions[i].input.lookups, []);
		assert.equal(questions[i].input.logs, undefined);
	}
	await assert.rejects(verified("0".repeat(64)), /prediction_seal/);
});
test("reject wrong sheet, partial review, swapped tickets or missing basis without accepting an owner signature", () => {
	const fixture = { ...b, summary: { ...b.summary, sheet: "0".repeat(64) } };
	const header = ["第三周助手开发复核", fixture.summary.sheet].join("\t");
	const lines = fixture.summary.cards.map((c) => [c.ticket, "证据不足", "fixture"].join("\t"));
	const text = [header, ...lines].join("\n");
	assert.throws(() => joinReview(b, text), /sheet/);
	assert.throws(() => joinReview(fixture, text.replace("助手开发复核", "开发复核签认")), /sheet/);
	assert.throws(() => joinReview(fixture, [header, ...lines.slice(1)].join("\n")), /incomplete/);
	assert.throws(() => joinReview(fixture, [header, ...lines.slice().reverse()].join("\n")), /ticket/);
	assert.throws(() => joinReview(fixture, text.replace("fixture", "")), /review_format/);
	for (const r of joinReview(fixture, text).metrics.results) assert.equal(r.eligible.missedConflicts.value, null);
});
test("reconstruct assistant-only development metrics, keeping the four baselines", async () => {
	const m = await replay();
	assert.deepEqual([m.independent, m.ownerVotes, m.pending], [0, 0, 0]);
	assert.equal(m.answers, b.summary.originals);
	assert.deepEqual(
		m.results.map((r) => r.version),
		["previous", "scoped", "claims", "fields", "context"],
	);
	assert.equal(m.eligibleConflicts, m.affectedProjects);
});
