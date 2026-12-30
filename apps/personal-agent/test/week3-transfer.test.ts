import assert from "node:assert/strict";
import { test } from "node:test";
import { blind } from "../scripts/npm-p0/week3-transfer/audit.ts";
import { cases } from "../scripts/npm-p0/week3-transfer/cases.ts";
import { commonJs } from "../scripts/npm-p0/week3-transfer/commonjs.ts";
import { compare, controls, signed } from "../scripts/npm-p0/week3-transfer/compare.ts";
import { planned } from "../scripts/npm-p0/week3-transfer/dispatch.ts";
import { frozen, root } from "../scripts/npm-p0/week3-transfer/source.ts";
import { safeRead } from "../src/tools/project.ts";

test("CommonJS keeps source coordinates, excludes shadowed calls and ignores local require", () => {
	const scan = (source: string) => commonJs("dep", "snapshot", [{ file: "src/a.js", source }]);
	const rows = scan("const lib=require('dep');\nlib.go();\nfunction f(lib){lib.go()}\nlib();");
	assert.deepEqual(
		rows.map((r) => [r.line, r.column, r.kind, r.exportName]),
		[
			[1, 7, "import", "module.exports"],
			[2, 5, "member", "module.exports"],
			[2, 1, "call", "module.exports"],
			[4, 1, "call", "module.exports"],
		],
	);
	assert.deepEqual(scan("function require(n){};const lib=require('dep');lib()"), []);
});

test("six paired public inputs differ only by the prespecified writing request", async () => {
	const inputs = cases();
	assert.equal(inputs.length, 6);
	for (const {
		slots: [a, b],
		source,
	} of inputs) {
		assert(source.pool > 0);
		assert.deepEqual({ ...a.request, system: `${a.request.system}\n${frozen().detail}` }, b.request);
		const data = JSON.parse(a.request.prompt);
		assert.deepEqual(data.lookups, []);
		assert.equal(data.logs, undefined);
		assert.equal(data.verifiedProposal, null);
	}
	await assert.rejects(planned("0".repeat(64)), /plan_changed/);
});

const b = await blind();
test("every parseable receipt appears intact without a prediction, hint or preselected rating", () => {
	assert.equal(b.html, safeRead(root, "review.html"));
	assert(!b.html.includes(frozen().detail));
	assert.doesNotMatch(
		b.html,
		/GLM-|SiliconFlow|scoped|previous|assessment|verdict|type="radio"[^>]*checked|<script src|<form|npm-\d+-/i,
	);
	assert.equal(b.predictions.length + b.summary.failures.length, 12);
	assert.equal(b.summary.ledger.attempts, 12);
	assert(b.summary.ledger.estimatedMicroCny + b.summary.ledger.heldMicroCny <= 1800000);
	const sections = [...b.html.matchAll(/<article [^>]+>([\s\S]*?)<\/article>/g)];
	assert.equal(sections.length, b.predictions.length);
	for (const [i, { choice, ticket }] of b.predictions.entries()) {
		const card = sections[i][1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
		assert(card.includes(`<blockquote>${choice.explanation}</blockquote>`));
		assert.equal(card.split(`name="${ticket}"`).length, 4);
	}
});

test("the probe never changes structure or contributes to natural conflict counts", () => {
	const accepted = b.predictions.filter((r) => r.result.accepted && r.choice.ids.length);
	const synthetic = controls(b.predictions);
	for (const row of synthetic) {
		assert.equal(row.pairs, accepted.length);
		assert.equal(row.alreadyRejected, 0);
	}
	const empty = compare([]);
	assert.equal(empty.results[0].eligible.missedConflicts.value, null);
});

test("missing signature or misbound answer fails before any owner statistics", () => {
	assert.throws(() => signed("", b.summary, b.predictions), /signature/);
	assert.throws(() => signed(`第三周开发复核签认 ${b.summary.sheet}`, b.summary, b.predictions), /incomplete/);
	const cards = b.summary.cards.map((c, i) => ({ ...c, ticket: `TEST${i}` }));
	const fixture = { ...b.summary, cards, sheet: "1".repeat(64) };
	const raw = [`第三周开发复核签认 ${fixture.sheet}`, ...cards.map((c) => `${c.ticket} 证据不足`)].join("\n");
	assert.throws(() => signed(raw, fixture, b.predictions), /misbound/);
});

test("eligible conflicts, structural rejects and indeterminate votes stay separate", () => {
	const example = b.predictions[0];
	const fixture = [true, false, true].map((accepted, i) => ({
		...example,
		ticket: `TEST${i}`,
		assessment: i === 2 ? ("review" as const) : ("conflict" as const),
		result: { ...example.result, accepted, previous: "consistent" as const, scoped: "review" as const },
	}));
	const metrics = compare(fixture);
	assert.equal(metrics.eligibleConflicts, 1);
	assert.equal(metrics.results[0].text.missedConflicts.denominator, 2);
	assert.equal(metrics.results[0].eligible.missedConflicts.value, 1);
	assert.equal(metrics.results[1].eligible.missedConflicts.value, 0);
	assert.equal(metrics.results[1].eligible.conflict.conflict, 0);
	assert.equal(metrics.results[1].eligible.review.total, 1);
});
