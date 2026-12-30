// Development controls and future search proposals share one rule language and one evidence pool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { frozenProgram, withProject } from "../scripts/rsi/gepa-funsearch/project.ts";
import { humanPairs, ordered, readRule, selectHuman, unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";
import { enable, p0 } from "../scripts/rsi/policy.ts";
import { material } from "../scripts/rsi/week8/material.ts";
import { rank, scanClient } from "../src/analysis/call-index.ts";

test("the proposal language cannot name packages, locations, actions, budgets or executable code", () => {
	const rule = humanPairs[1].primary.rule;
	for (const key of ["pkg", "caseId", "file", "line", "id", "formatRisk", "budget", "code", "predicate"])
		assert.throws(() => readRule({ ...rule, [key]: "example" }), /rule_fields/);
	for (const bindings of [["unknown"], ["var", "var"], ["alias", "var"], [0], [{}], "var", null])
		assert.throws(() => readRule({ ...rule, bindings }), /rule_bindings/);
	assert.throws(() => readRule({ ...rule, order: "releaseOrder" }), /rule_order/);
	assert.throws(() => readControl(JSON.stringify({ dataset: "multi", rule, policy: p0 })));
	for (const { primary, alternate } of humanPairs) {
		assert.deepEqual(readRule(primary.rule), primary.rule);
		assert.deepEqual(readRule(alternate.rule), alternate.rule);
	}
});

test("each rule enables only its selected host facts without replacing original calls or warnings", () => {
	const input = material().inputs[0];
	input.after = [
		["package.json", '{"main":"read.mjs"}'],
		["read.mjs", "export const decode = x => x;"],
	];
	input.client.files[0].source += [
		"",
		'var api = require("w8-forward"); api.run();',
		'require("w8-forward").read();',
		'const mod = require("w8-forward"); const { parse } = mod; parse();',
	].join("\n");
	const line = JSON.stringify(input);
	const policy = enable(enable(p0, "commonJsCalls"), "formatRisk");
	const base = predict(line, { dataset: "multi", policy });
	assert.equal(base.risk, true);
	assert.deepEqual(
		base.sites.map((s) => s.line),
		[2],
	);
	for (const [bindings, expected] of [
		[[], [2]],
		[["var"], [2, 3]],
		[["direct"], [2, 4]],
		[["alias"], [2, 5]],
		[
			["var", "direct", "alias"],
			[2, 3, 4, 5],
		],
	] as const) {
		const control = readControl(JSON.stringify({ dataset: "multi", rule: { bindings, order: "rank" } }));
		const row = unpack(predict(line, control), "primary");
		assert.deepEqual(
			row.sites.map((s) => s.line),
			expected,
		);
		assert.deepEqual({ ...row, sites: row.sites.slice(0, 1) }, base);
	}
});

test("call priority preserves risk tiers, stable ties, and multiple columns on one physical line", () => {
	const input = material().inputs[1];
	input.client.files[0].source = 'import {a,b,c} from "w8-stream";\na(); b();\nc();';
	const pool = rank(scanClient(input.name, input.client), []).ranked;
	pool[0].risk = "named_removed";
	const first = ordered(pool, humanPairs[1].primary.rule);
	assert.deepEqual(first, [pool[0], pool[3], pool[4], pool[5], pool[1], pool[2]]);
	assert.equal(first[1].line, first[2].line);
	assert.notEqual(first[1].column, first[2].column);
	const line = JSON.stringify(input);
	const rows = humanPairs.map(({ primary }) =>
		predict(line, readControl(JSON.stringify({ dataset: "dev45", rule: primary.rule }))),
	);
	const base = unpack(rows[0], "primary");
	assert.deepEqual(base, predict(line, { dataset: "dev45", policy: enable(p0, "commonJsCalls") }));
	assert.deepEqual(unpack(rows[1], "alternate"), base);
	assert.deepEqual(unpack(rows[0], "alternate"), unpack(rows[1], "primary"));
	assert.deepEqual(
		rows[1].sites.slice(0, 3).map((s) => s.kind),
		["call", "call", "call"],
	);
	const ids = pool.map((s) => s.id);
	for (const alternate of [ids.slice(1), ids.map(() => ids[0]), ["invented", ...ids.slice(1)]])
		assert.throws(() => unpack(Object.assign({}, base, { alternate }), "alternate"), /permutation|foreign_id/);
});

test("shared compiler identity is scoped to the exact input, even if a project fails", () => {
	const files = material().inputs[0].client.files;
	const program = withProject(() => {
		const one = frozenProgram(files);
		assert.equal(frozenProgram([...files]), one);
		return one;
	});
	assert.throws(
		() =>
			withProject(() => {
				frozenProgram(files);
				frozenProgram(files.map((f) => ({ ...f })));
			}),
		/scope_drift/,
	);
	assert.notEqual(
		withProject(() => frozenProgram(files)),
		program,
	);
});

test("selection vetoes regressions, then considers top-three hits, strict hits and complexity", () => {
	const scores = humanPairs.flatMap(({ primary, alternate }) =>
		[primary, alternate].map(({ id }) => ({ id, knownTop3: 2, knownSites: 6, regressed: false })),
	);
	assert.throws(() => selectHuman(scores.slice(1)), /incomplete_menu/);
	assert.equal(selectHuman(scores).id, "original");
	scores[2].knownTop3++;
	scores[3].knownSites++;
	assert.equal(selectHuman(scores).id, "combined");
	scores[3].knownTop3++;
	assert.equal(selectHuman(scores).id, "bindings");
	scores[2].knownSites++;
	assert.equal(selectHuman(scores).id, "bindings");
	scores[3].regressed = true;
	assert.equal(selectHuman(scores).id, "combined");
});
