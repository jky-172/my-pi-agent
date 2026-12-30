// Exercise the real framing, meter and rejection path without running a Linux sandbox in unit tests.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { type TestContext, test } from "node:test";
import { buildPredictor } from "../scripts/rsi/gepa-funsearch/isolate-rule.ts";
import { probe } from "../scripts/rsi/gepa-funsearch/measure.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { humanPairs, unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";
import type { Input } from "../scripts/rsi/policy.ts";

const predictor = await buildPredictor("node.tar.xz");
const { rule } = humanPairs[1].primary;
const control = { dataset: "multi", rule };
const input: Input = {
	name: "sample",
	client: { snapshot: "one", gaps: [], files: [{ file: "a.cjs", source: 'var x = require("sample"); x.run();' }] },
	before: [["package.json", "{}"]],
	after: [["package.json", "{}"]],
	bodies: [],
};
const row = predict(JSON.stringify(input), readControl(JSON.stringify(control)));
const usage = { cpuUs: 42, peakKiB: 100 };

function channel(t: TestContext, header: object, receipt: object, settlement: object) {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const sent: unknown[] = [];
	const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null, kill: t.mock.fn() });
	const spawn = t.mock.method(childProcess, "spawn", () => child);
	syncBuiltinESMExports();
	t.after(() => {
		spawn.mock.restore();
		syncBuiltinESMExports();
	});
	let frame = 0;
	stdin.on("data", (chunk: Buffer) => {
		frame++;
		if (frame === 1) assert.match(chunk.toString(), /^\d+ multi\n$/);
		else if (frame === 2) stderr.write(`disk 4096 ${chunk.length}\nrss 90\n`);
		else if (frame === 3) {
			assert.deepEqual(JSON.parse(chunk.toString()), control);
			stdout.write(`${JSON.stringify(header)}\n`);
		} else {
			sent.push(JSON.parse(chunk.toString()));
			stdout.write(`${JSON.stringify(receipt)}\n`);
		}
	});
	stdin.on("end", () => {
		stdout.end(`${JSON.stringify(settlement)}\n`);
		stderr.end();
		child.emit("close", 0);
	});
	return sent;
}

test("a rejected control stops further inputs and still settles the isolated worker", async (t) => {
	const sent = channel(t, { isolation: probe }, { index: 0, row, ...usage }, { count: 1, ...usage });
	const sample = { ...input, expected: "private" };
	const result = await predictor.evaluate(rule, [sample, sample], 5000, (actual, index) => {
		assert.equal(index, 0);
		assert.deepEqual(actual, unpack(row, "primary"));
		assert.equal(actual.sites.length, 1);
		return false;
	});
	assert.deepEqual(sent, [input]);
	assert.partialDeepStrictEqual(result, { count: 1, isolation: probe, ...usage });
	assert.match(predictor.worker, /^[a-f0-9]{64}$/);
});

test("failed isolation prevents the first project from being sent", async (t) => {
	const sent = channel(t, { isolation: { ...probe, uid: 0 } }, {}, {});
	await assert.rejects(
		predictor.evaluate(rule, [input], 5000, () => true),
		/isolation_failed/,
	);
	assert.deepEqual(sent, []);
});

for (const [change, reason] of [
	[{ index: 1 }, "out_of_order"],
	[{ row: { ...row, decision: "passed" } }, "unexpected_decision"],
	[{ row: { ...row, sites: [{ ...row.sites[0], snapshot: "two" }] } }, "foreign_site"],
	[{ row: { ...row, alternate: ["unbound"] } }, "foreign_id"],
] as const) {
	test(`worker output is rejected before scoring on ${reason}`, async (t) => {
		channel(t, { isolation: probe }, { index: 0, row, ...usage, ...change }, {});
		await assert.rejects(
			predictor.evaluate(rule, [input], 5000, () => assert.fail()),
			new RegExp(reason),
		);
	});
}

test("a short stream cannot hide a missing settlement or decreasing resource totals", async (t) => {
	channel(t, { isolation: probe }, { index: 0, row, ...usage }, { count: 1, ...usage, cpuUs: 41 });
	await assert.rejects(
		predictor.evaluate(rule, [input], 5000, () => false),
		/cpu_usage/,
	);
});
