// The two archived development batches expose different actions on the same static input.
import assert from "node:assert/strict";
import { test } from "node:test";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { enable, p0 } from "../scripts/rsi/policy.ts";
import { material } from "../scripts/rsi/week8/material.ts";

test("the wire accepts only public projects and a registered control", () => {
	const { inputs } = material();
	const control = { dataset: "dev45", policy: p0 } as const;
	assert.deepEqual(readControl(JSON.stringify(control)), control);
	assert.throws(() => readControl(JSON.stringify({ ...control, policy: enable(p0, "formatRisk") })));
	assert.throws(() => readControl(JSON.stringify({ ...control, policy: { ...p0, commonJsCalls: "false" } })));
	assert.throws(() =>
		readControl(
			JSON.stringify({ dataset: "multi", policy: { releaseOrder: true, commonJsCalls: true, formatRisk: true } }),
		),
	);
	assert.throws(() => predict(JSON.stringify({ ...inputs[0], labels: [] }), control));
});

test("dev45 keeps known CommonJS bindings and never enables format warnings", () => {
	const { inputs } = material();
	const policy = enable(p0, "commonJsCalls");
	const [direct, , shadowed, forwarded] = inputs.map((input) =>
		predict(JSON.stringify(input), { dataset: "dev45", policy }),
	);
	assert.deepEqual(direct.applicable, ["commonJsCalls"]);
	assert.equal(direct.risk, false);
	assert.equal(direct.sites.length, 1);
	const { file, line, column, kind, entry, exportName, members } = direct.sites[0];
	assert.deepEqual(
		{ file, line, column, kind, entry, exportName, members },
		{
			file: "forward.cjs",
			line: 2,
			column: 1,
			kind: "call",
			entry: "w8-forward",
			exportName: "decode",
			members: [],
		},
	);
	assert.deepEqual(shadowed.sites, []);
	assert.deepEqual(forwarded.sites, []);
});

test("multi keeps format detection independent from the supplemental calls", () => {
	const [input] = material().inputs;
	input.after = [
		["package.json", '{"main":"read.mjs"}'],
		["read.mjs", "export const decode = x => x;"],
	];
	const policy = enable(p0, "formatRisk");
	const line = JSON.stringify(input);
	const warning = predict(line, { dataset: "multi", policy });
	assert.deepEqual(warning, { applicable: ["commonJsCalls", "formatRisk"], sites: [], risk: true });
	const combined = predict(line, { dataset: "multi", policy: enable(policy, "commonJsCalls") });
	assert.equal(combined.sites.length, 1);
	assert.equal(combined.risk, true);
});

test("multi can reorder the fixed pool using only the supplied release", () => {
	const input = material().inputs[1];
	input.client.files[0].source = 'import { untouched, decode } from "w8-stream";\ndecode(chunk.bytes);';
	const line = JSON.stringify(input);
	const base = predict(line, { dataset: "multi", policy: p0 });
	const ordered = predict(line, { dataset: "multi", policy: enable(p0, "releaseOrder") });
	assert.deepEqual(ordered.applicable, ["releaseOrder"]);
	assert.deepEqual(
		base.sites.map((site) => site.exportName),
		["untouched", "decode", "decode"],
	);
	assert.deepEqual(ordered.sites, [base.sites[1], base.sites[2], base.sites[0]]);
});
