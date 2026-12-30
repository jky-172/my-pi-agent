// Replays frozen project projections, reserving each worker invocation before launch.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { digest } from "../npm-p0/week3-closeout/seal.ts";
import { encode, put, read } from "./archive.ts";
import type { Cell } from "./judge.ts";
import { actions, budget, type Input, type Observation, type Policy, policyId } from "./policy.ts";

type Receipt = { spec: string; result: Cell; pin: string };

export function trial(dir: string, worker: string | undefined, planPin: string) {
	const used = new Set<string>();
	const cells: Cell[] = [];
	function run(key: string, inputs: Input[], policy: Policy, ms = budget.wallMs): Cell {
		assert.match(key, /^[a-zA-Z0-9-]+$/);
		assert(!used.has(key), "duplicate_cell");
		used.add(key);
		const name = `cell-${key}.json`;
		const reservation = `reserve-${key}.json`;
		const spec = digest(encode({ planPin, key, policy, inputs }));
		if (existsSync(join(dir, name))) {
			const receipt = read<Receipt>(dir, name);
			assert.equal(receipt.spec, spec, "cell_spec_drift");
			assert.equal(digest(encode(receipt.result)), receipt.pin, "cell_result_drift");
			validate(receipt.result, inputs, ms);
			if (receipt.result.kind === "failed" && receipt.result.reason === "budget") assert(ms <= 0, "budget_drift");
			else assert.equal(read(dir, reservation), spec, "missing_or_changed_reservation");
			cells.push(receipt.result);
			return receipt.result;
		}
		assert(worker, "missing_sealed_cell");
		let result: Cell;
		if (existsSync(join(dir, reservation))) {
			assert.equal(read(dir, reservation), spec, "reservation_drift");
			// An interrupted static cell has no fee to reconcile, but unknown wall time.
			result = { kind: "failed", reason: "interrupted", wallMs: Math.max(ms, 0) };
		} else if (ms <= 0) {
			result = { kind: "failed", reason: "budget", wallMs: 0 };
		} else {
			put(dir, reservation, spec);
			result = execute(worker, inputs, policy, ms);
		}
		put(dir, name, { spec, result, pin: digest(encode(result)) });
		validate(result, inputs, ms);
		cells.push(result);
		return result;
	}
	return { run, used, cells };
}

// Both stdout and persisted receipts cross the prediction boundary. In particular,
// a static worker cannot smuggle a test verdict in alongside its format flag.
function validate(cell: Cell, inputs: Input[], limit: number) {
	assert(Number.isFinite(cell.wallMs) && cell.wallMs >= 0, "invalid_elapsed");
	if (cell.kind === "failed") {
		assert(["timeout", "worker_failed", "interrupted", "budget"].includes(cell.reason), "invalid_failure");
		return;
	}
	assert.equal(cell.kind, "complete");
	assert(cell.wallMs <= limit, "budget_exceeded");
	assert(
		Number.isSafeInteger(cell.cpuUs) && cell.cpuUs >= 0 && Number.isSafeInteger(cell.peakKiB) && cell.peakKiB > 0,
	);
	assert.equal(cell.rows.length, inputs.length, "incomplete_worker");
	for (const [i, row] of cell.rows.entries()) {
		assert.deepEqual(Object.keys(row).sort(), ["applicable", "risk", "sites"], "unexpected_static_decision");
		assert.equal(typeof row.risk, "boolean", "unexpected_static_decision");
		assert(
			row.applicable.every((a) => actions.includes(a)) && new Set(row.applicable).size === row.applicable.length,
		);
		const ids = new Set<string>();
		for (const site of row.sites) {
			assert(["import", "member", "call"].includes(site.kind), "non_static_site");
			const raw: unknown = site;
			assert(
				raw && typeof raw === "object" && "snapshot" in raw && raw.snapshot === inputs[i].client.snapshot,
				"foreign_prediction",
			);
			assert("id" in raw && typeof raw.id === "string" && !ids.has(raw.id), "duplicate_site");
			ids.add(raw.id);
		}
	}
}

function execute(worker: string, inputs: Input[], policy: Policy, limit: number): Cell {
	const start = performance.now();
	const job = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${worker}`, worker], {
		input: JSON.stringify({ inputs, policy }),
		encoding: "utf8",
		env: {},
		windowsHide: true,
		maxBuffer: 4 * 1024 * 1024,
		timeout: Math.ceil(limit),
	});
	const wallMs = performance.now() - start;
	if (wallMs > limit || (job.error && "code" in job.error && job.error.code === "ETIMEDOUT"))
		return { kind: "failed", reason: "timeout", wallMs };
	try {
		assert.equal(job.status, 0);
		const { rows, cpuUs, peakKiB }: { rows: Observation[]; cpuUs: number; peakKiB: number } = JSON.parse(job.stdout);
		return { kind: "complete", rows, wallMs, cpuUs, peakKiB };
	} catch {
		return { kind: "failed", reason: "worker_failed", wallMs };
	}
}

export function cost(cells: Cell[]) {
	const completed = cells.filter((cell) => cell.kind === "complete");
	const known = completed.length === cells.length;
	return {
		wallMs: cells.reduce((sum, cell) => sum + cell.wallMs, 0),
		wallExact: cells.every((cell) => cell.kind !== "failed" || cell.reason !== "interrupted"),
		cpuUs: known ? completed.reduce((sum, cell) => sum + cell.cpuUs, 0) : null,
		peakKiB: known ? Math.max(0, ...completed.map((cell) => cell.peakKiB)) : null,
		workerInvocations: cells.filter((cell) => cell.kind !== "failed" || cell.reason !== "budget").length,
		policies: cells.length,
		retries: 0,
		modelRequests: 0,
		externalRuns: 0,
		inputTokens: 0,
		outputTokens: 0,
		microCny: 0,
	};
}

export function runPolicy(
	run: ReturnType<typeof trial>["run"],
	key: string,
	inputs: Input[],
	policy: Policy,
	ms?: number,
) {
	return run(`${key}-${policyId(policy).replaceAll("+", "-")}`, inputs, policy, ms);
}
