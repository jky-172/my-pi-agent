// Synthetic fixtures only. No pending cases or custody material are needed for this suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import { comparePilot } from "../scripts/npm-p0/week4/pilot-score.ts";
import { predict, reorder } from "../scripts/npm-p0/week4/pilot-static.ts";

function example(source: string) {
	return predict({
		name: "demo",
		client: { files: [{ file: "app.js", source }], snapshot: "mock", gaps: [] },
		before: [
			["package.json", "{}"],
			["index.js", "module.exports = f"],
		],
		after: [
			["package.json", '{"type":"module"}'],
			["index.js", "export default function f() {}"],
		],
	});
}

test("pilot separates lexical CJS calls and format changes from the original pool", () => {
	const r = example("const a=require('demo');\na();\nfunction f(a){a()}\nconst {go:b}=require('demo');\nb()");
	assert.equal(r.B.length, 0);
	assert.deepEqual(
		r.X.map((s) => [s.line, s.exportName]),
		[
			[2, "*"],
			[5, "go"],
		],
	);
	assert.deepEqual(r.transitions, ["demo"]);
	const shadow = example("function f(require){const a=require('demo');a()}");
	assert.deepEqual(shadow.transitions, []);
	assert.deepEqual(shadow.X, []);
});

test("rules reorder only existing IDs by whole-word mentions", () => {
	const pool = example("import {foo,bar} from 'demo';\nfoo();\nbar();").B;
	assert.equal(pool.length, 4);
	assert.deepEqual(
		reorder({ pool, bodies: ["barrier"] }).ids,
		pool.map((l) => l.id),
	);
	const { ids } = reorder({ pool, bodies: ["bar"] });
	assert.deepEqual(ids, [pool[1].id, pool[3].id, pool[0].id, pool[2].id]);
});

test("pending labels only, partial sites are excluded and repeated IDs rejected", () => {
	const result = example("const a=require('demo');\na();");
	const row: Parameters<typeof comparePilot>[0][number] = {
		caseId: "sample",
		upstream: "mock",
		language: "JS",
		from: "1",
		to: "2",
		result,
		rule: reorder({ pool: result.B, bodies: [] }),
		preview: { origin: "ai", review: "pending", complete: [], sites: result.X, suggestion: "regression" },
	};
	assert.equal(comparePilot([row])[0].X.hit, null);
	row.preview.complete = ["call"];
	const [r] = comparePilot([row]);
	assert.equal(r.B.hit, false);
	assert.equal(r.X.hit, true);
	assert.throws(() => comparePilot([row, row]), /duplicate_case/);
	row.preview.review = "signed";
	assert.throws(() => comparePilot([row]), /untrusted_label/);
});
