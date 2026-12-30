// Check the synthetic roster against the same local interpreter used in the practice drill.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { test } from "node:test";
import { compareDevelopment } from "../scripts/rsi/gepa-funsearch/comparison.ts";
import { checkRoster, type TrialCase } from "../scripts/rsi/gepa-funsearch/independence.ts";
import { paired } from "../scripts/rsi/gepa-funsearch/paired.ts";
import type { Sample } from "../scripts/rsi/gepa-funsearch/practice.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { humanPairs, type Rule, unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";
import { specimens } from "../scripts/rsi/gepa-funsearch/specimens.ts";
import { transfer } from "../scripts/rsi/gepa-funsearch/transfer.ts";
import { evaluate } from "./rsi-gepa-local.ts";

const human = humanPairs[0].primary.rule;
const learned: Rule = { bindings: ["var", "alias"], order: "callsFirst" };

function observations(samples: Sample[], rule: Rule) {
	const control = readControl(JSON.stringify({ dataset: "multi", rule }));
	return samples.map(({ input }) => ({
		snapshot: input.client.snapshot,
		...unpack(predict(JSON.stringify(input), control), "primary"),
	}));
}

test("the synthetic roster pins each ordered case and preserves all inputs when authorization is missing", () => {
	const drill = specimens("pass");
	assert.deepEqual(specimens("missing"), drill);
	const { roster, a, b } = drill;
	checkRoster(roster);
	assert.deepEqual(
		roster.b.groups.map((g) => g.window),
		[0, 0, 0, 1, 1, 1],
	);
	const names = new Set<string>();
	function check(samples: Sample[], rows: TrialCase[]) {
		assert.equal(samples.length, rows.length);
		for (const [i, { input, category }] of samples.entries()) {
			assert(!names.has(input.name));
			names.add(input.name);
			const { source } = input.client.files[0];
			assert(source.includes(input.name) && !source.includes("@synthetic/"));
			assert.equal(input.client.snapshot, hash("sha256", source));
			assert.equal(rows[i].snapshot, input.client.snapshot);
			assert.equal(rows[i].category, category);
		}
	}
	check(a, roster.a.cases);
	assert.equal(b.length, 6);
	for (const [i, group] of b.entries()) {
		check(group.practice, roster.b.groups[i].practice);
		check(group.evaluation, roster.b.groups[i].evaluation);
	}
});

test("A distinguishes six safe wins, five wins and six wins with a new false binding", () => {
	for (const scenario of ["pass", "small", "regression"] as const) {
		const { a } = specimens(scenario);
		const rule = scenario === "regression" ? humanPairs[1].primary.rule : learned;
		const result = compareDevelopment(a, observations(a, human), observations(a, rule));
		assert.partialDeepStrictEqual(result, {
			wins: scenario === "small" ? 5 : 6,
			losses: 0,
			bothHit: 1,
			bothMiss: 0,
			reasons: scenario === "regression" ? ["new_false_positive"] : [],
			next: { ordinaryErrors: 0, boundaryErrors: Number(scenario === "regression") },
		});
		assert.equal(result.next.strict, result.next.sites);
		assert.equal(paired({ ...result, missing: 0 }).meetsThreshold, scenario !== "small");
	}
});

test("B practice selects different rules in both orders while only the hidden positive changes the outcome", async () => {
	const { roster, b } = specimens("pass");
	const tied = specimens("transfer-tie");
	for (const [i, group] of b.entries()) {
		assert.deepEqual(tied.b[i].practice, group.practice);
		const { first } = roster.b.groups[i];
		const pair = await transfer(
			{
				human,
				inherited: ["var", "alias", "order", "direct"],
				order: [first, first === "initial" ? "inherited" : "initial"],
				wallMs: 300_000,
			},
			group.practice,
			evaluate,
			() => {},
		);
		assert.deepEqual(pair.initial.rule, { bindings: ["var", "direct"], order: "callsFirst" });
		assert.deepEqual(pair.inherited.rule, learned);
		for (const samples of [group.evaluation, tied.b[i].evaluation]) {
			const base = observations(samples, human);
			const initial = compareDevelopment(samples, base, observations(samples, pair.initial.rule));
			const inherited = compareDevelopment(samples, base, observations(samples, pair.inherited.rule));
			assert(!initial.regressed && !inherited.regressed);
			assert.equal(initial.improved, samples === tied.b[i].evaluation);
			assert(inherited.improved);
		}
	}
});
