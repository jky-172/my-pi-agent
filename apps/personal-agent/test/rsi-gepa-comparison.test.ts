// Compare complete synthetic predictions with the same interpreter used by the isolated worker.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareDevelopment, type DevelopmentRow } from "../scripts/rsi/gepa-funsearch/comparison.ts";
import { samples } from "../scripts/rsi/gepa-funsearch/practice.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { humanPairs, type Rule, unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";

const batch = samples("practice");
const original = humanPairs[0].primary.rule;
const combined: Rule = { bindings: ["var", "alias"], order: "callsFirst" };

function observations(rule: Rule): DevelopmentRow[] {
	const control = readControl(JSON.stringify({ dataset: "multi", rule }));
	return batch.map(({ input }) => ({
		snapshot: input.client.snapshot,
		...unpack(predict(JSON.stringify(input), control), "primary"),
	}));
}

test("paired gains count each project once, including two strict calls on one line", () => {
	const result = compareDevelopment(batch, observations(original), observations(combined));
	assert.partialDeepStrictEqual(result, {
		positives: 4,
		wins: 3,
		losses: 0,
		bothHit: 1,
		bothMiss: 0,
		net: 0.75,
		strictGained: 3,
		strictLost: 0,
		formatPositives: 1,
		base: { top3: 1, strict: 2, sites: 5, format: 1 },
		next: { top3: 4, strict: 5, sites: 5, format: 1, errors: 0, ordinary: 1, boundary: 5 },
		reasons: [],
		regressed: false,
		improved: true,
	});
});

test("ties stay in the denominator and a lost rank vetoes positive net gain even with more strict hits", () => {
	const first = observations({ bindings: [], order: "callsFirst" });
	const second = observations({ bindings: ["var", "alias"], order: "rank" });
	const result = compareDevelopment(batch, first, second);
	assert.deepEqual([result.wins, result.losses, result.bothHit, result.bothMiss, result.net], [2, 1, 1, 0, 0.25]);
	assert.deepEqual([result.strictGained, result.strictLost], [3, 0]);
	assert.deepEqual(result.reasons, ["lost_top3"]);
	assert(result.regressed && !result.improved);
	assert.equal(compareDevelopment(batch, second, first).net, -0.25);
	const tie = compareDevelopment(batch, first, first);
	assert.deepEqual([tie.bothHit, tie.bothMiss, tie.net, tie.regressed, tie.improved], [2, 2, 0, false, false]);
});

test("a missing column or a changed member vetoes gains despite preserving the top-three line", () => {
	const base = observations({ bindings: ["var"], order: "rank" });
	const next = observations(combined);
	const row = next.find((r) => r.sites.filter((site) => site.kind === "call").length === 2);
	assert(row);
	const removed = row.sites.pop();
	assert(removed);
	const missing = compareDevelopment(batch, base, next);
	assert.deepEqual([missing.wins, missing.losses, missing.strictLost], [2, 0, 1]);
	assert.deepEqual(missing.reasons, ["lost_strict"]);
	row.sites.push({ ...removed, members: ["other"] });
	const changed = compareDevelopment(batch, base, next);
	assert.deepEqual(changed.reasons, ["lost_strict", "new_false_positive"]);
	assert.equal(changed.addedErrors, 1);
	assert(!changed.improved);
});

test("inherited errors remain visible and only new bindings veto the comparison", () => {
	const base = observations({ bindings: ["direct"], order: "rank" });
	const next = observations(humanPairs[1].primary.rule);
	const kept = compareDevelopment(batch, base, next);
	assert.equal(kept.base.boundaryErrors, 1);
	assert.equal(kept.next.boundaryErrors, 1);
	assert.equal(kept.addedErrors, 0);
	assert(kept.improved);
	const boundary = next.find((row) => row.sites.some((s) => s.file === "standin.cjs"));
	assert(boundary);
	boundary.sites[0].members = ["changed"];
	const replaced = compareDevelopment(batch, base, next);
	assert.equal(replaced.next.errors, replaced.base.errors);
	assert.deepEqual(replaced.reasons, ["new_false_positive"]);
	const index = batch.findIndex((sample) => sample.category === "ordinary");
	const { name, client } = batch[index].input;
	for (const column of [1, 2]) {
		next[index].sites.push({
			kind: "call",
			file: client.files[0].file,
			line: 1,
			column,
			entry: name,
			exportName: "*",
			members: [],
		});
	}
	const result = compareDevelopment(batch, base, next);
	assert.deepEqual([result.next.ordinaryErrors, result.next.boundaryErrors, result.addedErrors], [1, 1, 3]);
});

test("format errors are compared by case, separate from binding errors", () => {
	const base = observations(original);
	const next = observations(combined);
	const correct = batch.findIndex((sample) => sample.expected.risk);
	const wrong = batch.findIndex((sample) => !sample.expected.risk);
	next[correct].risk = false;
	next[wrong].risk = true;
	const result = compareDevelopment(batch, base, next);
	assert.deepEqual([result.next.format, result.next.falseRisk, result.next.errors], [0, 1, 0]);
	assert.deepEqual([result.lostRisk, result.addedFalseRisk], [1, 1]);
	assert.deepEqual(result.reasons, ["false_risk", "lost_risk"]);
	assert(!result.improved);
	base[correct].risk = false;
	base[wrong].risk = true;
	assert(compareDevelopment(batch, base, next).improved);
});

test("the control and candidate must cover the same ordered, unique projects including empty rows", () => {
	const rows = observations(original);
	assert.throws(() => compareDevelopment(batch, rows.slice(1), rows), /missing_baseline/);
	assert.throws(() => compareDevelopment(batch, rows, rows.slice(1)), /missing_candidate/);
	const repeated = [...rows, rows[0]];
	assert.throws(() => compareDevelopment([...batch, batch[0]], repeated, repeated), /duplicate_snapshot/);
	assert.throws(() => compareDevelopment(batch, rows.with(1, rows[0]), rows), /prediction_order/);
	assert.throws(() => compareDevelopment(batch, rows, [rows[1], rows[0], ...rows.slice(2)]), /prediction_order/);
	assert.throws(() => compareDevelopment(batch.slice(0, 1), [rows[0]], [rows[0]]), /missing_positive_or_control/);
	const foreign = rows.find((r) => r.sites.length);
	assert(foreign);
	Object.assign(foreign.sites[0], { snapshot: "other" });
	assert.throws(() => compareDevelopment(batch, rows, rows), /foreign_site/);
});
