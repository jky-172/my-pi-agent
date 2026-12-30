// The prediction process receives no labels or signing keys. Replay never takes a worker path.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { protocol } from "../../../src/evolution/validation.ts";
import { filePin, put, read, seal, verify } from "../archive.ts";
import { enable, type Input, p0 } from "../policy.ts";
import { cost, trial } from "../trial.ts";

export type Plan = {
	kind: "synthetic-drill";
	version: string;
	inputs: Input[];
	labels: string;
	worker: string;
	protocol: typeof protocol;
	action: "commonJsCalls";
	positives: number;
	controls: number;
	keys: Record<"owner" | "reviewer", string>;
	implementation: Record<string, string>;
	environment: { node: string; platform: string; arch: string };
};

export function pair(dir: string, pin: string, worker?: string) {
	const inputsDir = join(dir, "public");
	verify(inputsDir, pin);
	const plan = read<Plan>(inputsDir, "plan.json");
	assert.equal(plan.kind, "synthetic-drill");
	assert.deepEqual(plan.protocol, protocol);
	assert.equal(plan.action, "commonJsCalls");
	const { inputs } = plan;
	assert.equal(new Set(inputs.map((i) => i.client.snapshot)).size, inputs.length, "duplicate_case");
	const predictions = join(dir, "predictions");
	const { run, cells } = trial(predictions, worker, pin);
	const baseline = run("baseline", inputs, p0, protocol.wallMs);
	const candidate = run("candidate", inputs, enable(p0, plan.action), protocol.wallMs - baseline.wallMs);
	assert.equal(baseline.kind, "complete");
	assert.equal(candidate.kind, "complete");
	const usage = cost(cells);
	assert(usage.wallExact && usage.wallMs <= protocol.wallMs && usage.workerInvocations === 2);
	const settlement = { kind: "static", settled: true, usage };
	if (worker) put(predictions, "usage.json", settlement);
	else assert.deepEqual(read(predictions, "usage.json"), settlement, "cost_drift");
	assert.deepEqual(
		readdirSync(predictions)
			.filter((name) => name !== "seal.json")
			.sort(),
		["cell-baseline.json", "cell-candidate.json", "reserve-baseline.json", "reserve-candidate.json", "usage.json"],
	);
	return { plan, baseline, candidate, usage };
}

if (import.meta.main) {
	const [dir, pin, temp] = process.argv.slice(2);
	assert(process.send && dir && pin && temp);
	const worker = join(temp, "worker.cjs");
	const inputsDir = join(dir, "public");
	verify(inputsDir, pin);
	assert.equal(filePin(temp, "worker.cjs"), read<Plan>(inputsDir, "plan.json").worker);
	pair(dir, pin, worker);
	const root = seal(join(dir, "predictions"));
	process.send({ kind: "sealed", root }, () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0));
}
