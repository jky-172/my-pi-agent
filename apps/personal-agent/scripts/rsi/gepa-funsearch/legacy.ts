// Read-only resource control. Keep the old whole-batch payload and target, never write to an archive.
import assert from "node:assert/strict";
import { join } from "node:path";
import { build } from "esbuild";
import { hash } from "../../../src/evolution/validation.ts";
import { encode, filePin, read, verify } from "../archive.ts";
import type { Cell } from "../judge.ts";
import { budget, enable, p0 } from "../policy.ts";
import { openPlan } from "../validation/private.ts";
import { launch, probe } from "./measure.ts";

type Result = Extract<Cell, { kind: "complete" }>;
const start = performance.now();
const [dataset, runtime] = process.argv.slice(2);
assert(dataset === "dev45" || dataset === "multi");
let elapsed = 0;

async function run(input?: string) {
	const before = performance.now();
	const { job, finish } = launch(dataset === "dev45" ? "dev45" : "multi", runtime, budget.wallMs - elapsed);
	job.stdin.end(input);
	let stdout = "";
	job.stdout.setEncoding("utf8");
	for await (const block of job.stdout) {
		stdout += block;
		assert(stdout.length < 32 * 1024 * 1024);
	}
	const { samples, peak } = await finish();
	const wallMs = performance.now() - before;
	elapsed += wallMs;
	assert(elapsed <= budget.wallMs);
	const result = JSON.parse(stdout);
	assert.deepEqual(result.isolation, probe);
	// The legacy sandbox reports RSS, but never samples its temporary runtime files.
	return { result, wallMs, samples, peak };
}

async function dev45() {
	const dir = ".artifacts/rsi-dev45/run";
	const pin = "a26fe404a5b162b2c6fc0f07e3dc8b66b894bebb0ec3b394590ea14877308a4c";
	const { inputs } = openPlan(dir, pin);
	const folder = join(dir, "predictions");
	verify(folder, "601603cdb8702dffd3e6f24e12fc977e9f44ca66eeb6193178b23a16fd0bf231");
	const bundle = await build({
		entryPoints: [join(import.meta.dirname, "../validation/target.ts")],
		bundle: true,
		write: false,
		platform: "node",
		target: "node18",
		format: "cjs",
		logLevel: "error",
	});
	const worker = bundle.outputFiles[0].text;
	assert.equal(hash(worker), read<{ worker: string }>(folder, "isolation.json").worker);
	for (const [key, action, policy] of [
		["baseline", "P0", p0],
		["candidate", "commonJsCalls", enable(p0, "commonJsCalls")],
	] as const) {
		const cell = read<{ spec: string; result: Result }>(folder, `cell-${key}.json`);
		assert.equal(cell.spec, hash(encode({ planPin: pin, key, policy, inputs })));
		const input = JSON.stringify({ worker, payload: { inputs, action } });
		const { result, ...usage } = await run(input);
		assert.deepEqual(result.rows, cell.result.rows, "legacy_prediction_drift");
		console.log({ key, ...usage, peakKiB: result.peakKiB, rows: result.rows.length });
	}
}

async function multi() {
	const dir = ".artifacts/rsi-multi";
	verify(join(dir, "grid"), "fecb79b93872f77d008d6035d0a5c5a279dc2347b9691f02f1c4e746c6bd569f");
	assert.equal(filePin(dir, "payload.bin"), read<{ payload: string }>(dir, "grid/transport.json").payload);
	const { result, ...usage } = await run();
	const cells: Result[] = result.cells;
	const grid = read<{ cells: Result[] }>(dir, "grid/observations.json");
	assert.deepEqual(
		cells.map((c) => c.rows),
		grid.cells.map((c) => c.rows),
		"legacy_prediction_drift",
	);
	console.log({
		...usage,
		peakKiB: Math.max(...cells.map((c) => c.peakKiB)),
		rows: cells.reduce((n, c) => n + c.rows.length, 0),
	});
}

if (dataset === "dev45") await dev45();
else await multi();
console.log({ dataset, elapsed, totalMs: performance.now() - start });
