// The only launcher for this offline pilot. Both arms must run in fresh Linux namespaces.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { hash, protocol } from "../../../src/evolution/validation.ts";
import { encode, put, read, seal, verify } from "../archive.ts";
import type { Cell } from "../judge.ts";
import { enable, p0 } from "../policy.ts";
import { cost, trial } from "../trial.ts";
import { openPlan, type Plan } from "./private.ts";

const expected = {
	node: "v18.20.8",
	uid: 65534,
	network: "ENETUNREACH",
	write: "EROFS",
	child: "EPERM",
	credentials: "empty",
	hostFiles: "absent",
};
const arms = [
	["baseline", "P0", p0],
	["candidate", "commonJsCalls", enable(p0, "commonJsCalls")],
] as const;

export function reopen(dir: string, pin: string, root: string, plan: Plan) {
	const folder = join(dir, "predictions");
	verify(folder, root);
	const evidence = read<{ probes: unknown[]; worker: string }>(folder, "isolation.json");
	assert.deepEqual(evidence.probes, [expected, expected], "unverified_isolation");
	assert.match(evidence.worker, /^[a-f0-9]{64}$/);
	const { run, cells } = trial(folder, undefined, pin);
	const baseline = run("baseline", plan.inputs, p0, protocol.wallMs);
	assert.equal(baseline.kind, "complete");
	const candidate = run("candidate", plan.inputs, enable(p0, "commonJsCalls"), protocol.wallMs - baseline.wallMs);
	assert.equal(candidate.kind, "complete");
	const usage = cost(cells);
	assert(usage.wallExact && usage.wallMs <= protocol.wallMs && usage.workerInvocations === 2);
	assert.deepEqual(read(folder, "usage.json"), usage, "usage_drift");
	return { baseline, candidate, usage, evidence };
}

export async function predict(dir: string, pin: string, archive: string) {
	const plan = openPlan(dir, pin);
	const folder = join(dir, "predictions");
	mkdirSync(folder, { mode: 0o700 });
	const bundle = await build({
		entryPoints: [join(import.meta.dirname, "target.ts")],
		bundle: true,
		write: false,
		platform: "node",
		target: "node18",
		format: "cjs",
		logLevel: "error",
	});
	const worker = bundle.outputFiles[0].text;
	const probes: unknown[] = [],
		cells: Cell[] = [];
	const wsl = process.platform === "win32";
	assert(wsl || process.platform === "linux", "linux_required");
	const runner = wsl ? "scripts/rsi/validation/sandbox.py" : join(import.meta.dirname, "sandbox.py");
	const args = ["-B", runner, archive];
	const inputs = plan.inputs;
	for (const [key, action, policy] of arms) {
		const spec = hash(encode({ planPin: pin, key, policy, inputs }));
		const limit = protocol.wallMs - cost(cells).wallMs;
		assert(limit > 0, "budget");
		put(folder, `reserve-${key}.json`, spec);
		const input = JSON.stringify({ worker, payload: { inputs, action } });
		const start = performance.now();
		const job = spawnSync(wsl ? "wsl.exe" : "python3", wsl ? ["--exec", "python3", ...args] : args, {
			cwd: join(import.meta.dirname, "../../.."),
			input,
			encoding: "utf8",
			timeout: Math.ceil(limit),
			maxBuffer: 32 * 1024 * 1024,
			windowsHide: true,
			env: wsl ? { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } : { PATH: "/usr/bin:/bin" },
		});
		const wallMs = performance.now() - start;
		assert(!job.error && job.status === 0 && wallMs <= limit, "isolated_prediction_failed");
		const result: Extract<Cell, { kind: "complete" }> & { isolation: unknown } = JSON.parse(job.stdout);
		assert.deepEqual(result.isolation, expected, "isolation_failed");
		probes.push(result.isolation);
		const cell = {
			kind: "complete",
			rows: result.rows,
			wallMs,
			cpuUs: result.cpuUs,
			peakKiB: result.peakKiB,
		} as const;
		cells.push(cell);
		put(folder, `cell-${key}.json`, { spec, result: cell, pin: hash(encode(cell)) });
	}
	put(folder, "isolation.json", { probes, worker: hash(worker) });
	put(folder, "usage.json", cost(cells));
	const root = seal(folder);
	reopen(dir, pin, root, plan);
	return root;
}
