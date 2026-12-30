import assert from "node:assert/strict";
import { test } from "node:test";
import { blind, joinReview, verified } from "../scripts/npm-p0/week3-entries/audit.ts";
import { planned } from "../scripts/npm-p0/week3-entries/dispatch.ts";
import { replay } from "../scripts/npm-p0/week3-entries/replay.ts";
import { artifact } from "../scripts/npm-p0/week3-entries/source.ts";
import { rankRequest } from "../scripts/npm-p0/week3-repair/ranking.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const b = await blind();
test("distinct downstream projects each receive just the original reranker request", async () => {
	const { manifest, items } = await planned(b.summary.anchor);
	assert(items.length > 0 && items.length <= 12);
	assert.equal(new Set(items.map((r) => r.source.downstream.repo)).size, items.length);
	assert.equal(manifest.screened.length + manifest.rejected.length, 24);
	for (const row of items) {
		assert(items.filter((r) => r.source.before.repo === row.source.before.repo).length <= 5);
		assert(!items.some((r) => r.source.downstream.repo === row.source.before.repo));
	}
	const riskCount = items.filter((r) => r.source.risks > 0).length;
	assert(riskCount > 0);
	assert(items.some((r) => r.source.entries.length > 1 && r.source.kinds.length > 1));
	assert(items.slice(0, riskCount).every((r) => r.source.risks > 0));
	for (const row of items) {
		assert.equal(row.slots.length, 1);
		assert.deepEqual(row.slots[0].request, rankRequest(row.item, p, "rerank", []));
		const { packageName, from, to } = row.source;
		const before = artifact(packageName, from);
		const after = artifact(packageName, to);
		const manifest = after.files.get("package.json");
		assert(manifest);
		const exportsMap = JSON.parse(manifest).exports;
		assert(exportsMap);
		for (const api of row.item.details.api) {
			assert(api.entry.startsWith(`${packageName}/`));
			assert(api.before.target.kind === "resolved" && before.files.has(api.before.target.file));
			assert.equal(api.after.target.kind, "blocked");
			const key = `.${api.entry.slice(packageName.length)}`;
			assert(!Object.keys(exportsMap).some((k) => k === key || k.includes("*") || k.endsWith("/")));
			assert.deepEqual(api.changes, [{ kind: "subpath_unavailable", exportName: null }]);
			assert(row.item.details.ranked.some((s) => s.entry === api.entry && s.risk === "subpath_unavailable"));
		}
	}
	assert.equal(b.summary.originals + b.summary.failures.length, items.length);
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
test("reconstruct assistant-only development metrics, keeping the five baselines", async () => {
	const m = await replay();
	assert.deepEqual([m.independent, m.ownerVotes, m.pending], [0, 0, 0]);
	assert.equal(m.answers, b.summary.originals);
	assert.deepEqual(
		m.results.map((r) => r.version),
		["previous", "scoped", "claims", "fields", "context", "entries"],
	);
	assert.equal(m.eligibleConflicts, m.affectedProjects);
	assert(m.conflictUpstreams <= m.eligibleConflicts);
	assert.equal(m.strata.risk[0].text.total + m.strata.withoutRisk[0].text.total, m.answers);
	for (const group of Object.values(m.strata)) assert.equal(group.length, 6);
});
