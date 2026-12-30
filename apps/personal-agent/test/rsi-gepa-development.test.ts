// Check the synthetic task splits, their exact call labels and the complete human menu.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { test } from "node:test";
import { development } from "../scripts/rsi/gepa-funsearch/development.ts";
import { type Sample, samples, scoreSample } from "../scripts/rsi/gepa-funsearch/practice.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { humanPairs, type Rule, selectHuman, unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";

const splits = ["practice", "selection", "evaluation"] as const;
const menu = humanPairs.flatMap(({ primary, alternate }) => [primary, alternate]);

function observe({ input }: Sample, rule: Rule) {
	const control = readControl(JSON.stringify({ dataset: "multi", rule }));
	return unpack(predict(JSON.stringify(input), control), "primary");
}

test("each split has fresh packages and source templates and never sends call markers", () => {
	const names = new Set<string>();
	const snapshots = new Set<string>();
	const templates = new Set<string>();
	function check({ input, expected, category }: Sample) {
		const { name, client } = input;
		const { source } = client.files[0];
		const template = source.replaceAll(name, "pkg");
		assert(!names.has(name) && !snapshots.has(client.snapshot) && !templates.has(template));
		names.add(name);
		snapshots.add(client.snapshot);
		templates.add(template);
		assert.equal(hash("sha256", source), client.snapshot);
		assert(!source.includes("/*call*/"));
		assert.equal(category === "positive", expected.calls.length > 0);
	}
	for (const row of [...samples("practice"), ...samples("selection")]) check(row);
	for (const batch of [1, 2] as const) {
		for (const split of splits) {
			const rows = development(batch, split);
			assert.deepEqual(rows, development(batch, split));
			assert.deepEqual(
				rows.slice(0, 3).map((row) => row.category),
				["ordinary", "boundary", "boundary"],
			);
			assert(rows.slice(3).every((row) => row.category === "positive"));
			for (const row of rows) check(row);
		}
	}
});

for (const batch of [1, 2] as const) {
	test(`batch ${batch} keeps true calls and format warnings and scores every human rule before selection`, () => {
		for (const split of splits) {
			const rows = development(batch, split);
			const base = rows.map((row) => observe(row, menu[0].rule));
			const n = rows.reduce((total, row) => total + row.expected.calls.length, 0);
			const scores = [
				...menu,
				{ id: "subset", rule: { bindings: ["var", "alias"], order: "callsFirst" } as const },
			].map(({ id, rule }) => {
				const scored = rows.map((row, index) => scoreSample(row, base[index], observe(row, rule)));
				for (const row of scored) {
					assert.deepEqual(row.lostHits, []);
					assert(!row.base.top3 || row.next.top3);
					assert.equal(row.base.risk, row.risk);
					assert.equal(row.next.risk, row.risk);
					assert.equal(row.base.strict.fp, 0);
				}
				const errors = scored.filter((s) => s.addedErrors.length);
				const unsafe = batch === 1 && (id === "combined" || id === "bindings");
				assert.equal(errors.length, Number(unsafe));
				if (unsafe) {
					assert.equal(errors[0].caseId, rows[2].input.client.snapshot);
					assert.equal(errors[0].addedErrors.length, 1);
				}
				return {
					id,
					knownTop3: scored.filter((s) => s.next.top3).length,
					knownSites: scored.reduce((sum, s) => sum + s.next.strict.tp, 0),
					regressed: errors.length > 0,
				};
			});
			assert.deepEqual(
				scores.map((s) => [s.id, s.knownTop3, s.knownSites]),
				[
					["original", 1, 2],
					["order", 2, 2],
					["combined", 5, n],
					["bindings", 4, n],
					["subset", 4, n - 1],
				],
			);
			if (split === "selection") {
				const chosen = selectHuman(scores.slice(0, menu.length));
				assert.equal(chosen.id, batch === 1 ? "order" : "combined");
			}
		}
	});
}

test("a shared physical line counts once for top three, but the entry and both columns must match", () => {
	const sample = development(1, "practice").find((row) => row.expected.calls.length === 2);
	assert(sample);
	const base = observe(sample, menu[0].rule);
	const actual = observe(sample, { bindings: ["var"], order: "rank" });
	const row = scoreSample(sample, base, actual);
	assert.equal(row.next.top3, true);
	const entry = `${sample.input.name}/io`;
	assert.deepEqual(
		row.addedHits.map((s) => [s.entry, s.line, s.column, s.exportName]),
		[
			[entry, 2, 1, "write"],
			[entry, 2, 10, "write"],
		],
	);
	for (const change of [{ entry: sample.input.name }, { column: 11 }, { exportName: "send" }]) {
		const sites = [actual.sites[0], { ...actual.sites[1], ...change }];
		const bad = scoreSample(sample, actual, { ...actual, sites });
		assert.equal(bad.lostHits.length, 1);
		assert.equal(bad.addedErrors.length, 1);
	}
});
