// Creates or resumes a synthetic RSI archive and independently recomputes sealed results.
import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { digest } from "../npm-p0/week3-closeout/seal.ts";
import { encode, filePin, loadOrPut, put, read, seal, verify } from "./archive.ts";
import { audit } from "./audit.ts";
import { experiment } from "./experiment.ts";
import { type Expected, type Group, register } from "./fixtures.ts";
import { actions, budget, p0 } from "./policy.ts";
import { cost, trial } from "./trial.ts";

type Plan = (
	| { schema: 1 }
	| {
			schema: 2;
			feeStatus: "zero_requests";
			concurrency: 1;
			denominators: { group: string; development: number; heldOut: number }[];
	  }
) & {
	scope: "synthetic";
	budget: typeof budget;
	actions: typeof actions;
	p0: typeof p0;
	implementation: Record<string, string>;
	worker: string;
	groups: Group[];
	labels: Record<"development" | "heldOut", string>;
};

function implementation() {
	return Object.fromEntries(
		[
			"archive.ts",
			"audit.ts",
			"experiment.ts",
			"fixtures.ts",
			"judge.ts",
			"main.ts",
			"policy.ts",
			"trial.ts",
			"worker.ts",
			"../../src/evolution/policy.ts",
			"../npm-p0/week3/score.ts",
			"../evaluation/claims.ts",
			"../npm-p0/week3-closeout/seal.ts",
		].map((path) => [path, digest(readFileSync(join(import.meta.dirname, path)))]),
	);
}

function calculate(dir: string, worker?: string) {
	const plan = read<Plan>(dir, "plan.json");
	assert(plan.schema === 1 || plan.schema === 2, "invalid_schema");
	assert.equal(plan.scope, "synthetic");
	assert.deepEqual(plan.budget, budget, "budget_drift");
	assert.deepEqual(plan.actions, actions, "action_drift");
	assert.deepEqual(plan.p0, p0, "baseline_drift");
	assert.match(plan.worker, /^[a-f0-9]{64}$/);
	if (plan.schema === 2) {
		assert.deepEqual(plan.implementation, implementation(), "implementation_drift");
		assert.equal(plan.feeStatus, "zero_requests", "unsettled_fee");
		assert.equal(plan.concurrency, 1, "concurrency_drift");
		assert.deepEqual(
			plan.denominators.map((row) => row.group),
			plan.groups.map((group) => group.id),
			"missing_denominator",
		);
	}
	const ids = plan.groups.map(({ id }) => id);
	assert.equal(new Set(ids).size, ids.length, "duplicate_group");
	const snapshots = plan.groups.flatMap((g) => [...g.development, ...g.heldOut].map((i) => i.client.snapshot));
	assert.equal(new Set(snapshots).size, snapshots.length, "duplicate_snapshot");
	for (const group of plan.groups) {
		assert(["callTop3", "formatRecall"].includes(group.primary), "unknown_primary");
		assert(["history", "calibration", "aligned", "shifted"].includes(group.batch), "unknown_batch");
		assert(group.development.length > 0, "missing_development");
		assert.equal(
			group.heldOut.length > 0,
			group.batch === "aligned" || group.batch === "shifted",
			"split_contamination",
		);
	}
	// Once the grid exists a restart may only rescore those exact predictions.
	const frozen = existsSync(join(dir, "holdout-grid.json"));
	const { run, used, cells } = trial(dir, frozen ? undefined : worker, filePin(dir, "plan.json"));
	const labels = new Map<string, Record<string, Expected>>();
	const report = experiment(
		plan.groups,
		run,
		(split) => {
			const cached = labels.get(split);
			if (cached) return cached;
			assert.equal(filePin(dir, `labels-${split}.json`), plan.labels[split], "label_drift");
			const value = read<Record<string, Expected>>(dir, `labels-${split}.json`);
			assert.deepEqual(
				Object.keys(value).sort(),
				plan.groups.flatMap((group) => group[split].map((input) => input.client.snapshot)).sort(),
				"label_roster_drift",
			);
			if (plan.schema === 2) {
				for (const [i, group] of plan.groups.entries())
					assert.equal(plan.denominators[i][split], positives(group, split, value), "denominator_drift");
			}
			labels.set(split, value);
			return value;
		},
		(name, entry) => {
			const cells = Object.fromEntries([...used].map((key) => [key, filePin(dir, `cell-${key}.json`)]));
			const checkpoint = { entry, cells };
			if (worker && !frozen) loadOrPut(dir, `${name}.json`, checkpoint);
			else assert.equal(digest(encode(checkpoint)), filePin(dir, `${name}.json`), `${name}_drift`);
		},
	);
	const named = readdirSync(dir).filter((name) => name.startsWith("cell-") && name.endsWith(".json"));
	assert.equal(named.length, used.size, "unplanned_cell");
	if (plan.schema === 2) {
		const record = { ...audit(report), total: cost(cells) };
		if (worker) loadOrPut(dir, "audit.json", record);
		else assert.equal(filePin(dir, "audit.json"), digest(encode(record)), "audit_drift");
	}
	return report;
}

function positives(group: Group, part: "development" | "heldOut", labels: Record<string, Expected>) {
	return group[part].filter((input) => {
		const label = labels[input.client.snapshot];
		assert.equal(typeof label.risk, "boolean", "missing_risk_truth");
		return group.primary === "callTop3" ? label.calls.length > 0 : label.risk;
	}).length;
}

export function replay(dir: string, pin: string) {
	verify(dir, pin);
	const report = calculate(dir);
	assert.equal(digest(encode(report)), filePin(dir, "results.json"), "results_drift");
	return report;
}

async function run(dir: string) {
	mkdirSync(dir, { recursive: true });
	assert(!existsSync(join(dir, "seal.json")), "already_sealed_use_replay");
	const lock = join(dir, ".writer");
	// A stale writer marker is recoverable once the previous process is gone.
	if (existsSync(lock)) {
		const pid = Number(readFileSync(lock, "utf8"));
		assert(Number.isSafeInteger(pid) && pid > 0, "invalid_writer");
		try {
			process.kill(pid, 0);
			assert.fail("active_writer");
		} catch (error) {
			if (!(error && typeof error === "object" && "code" in error && error.code === "ESRCH")) throw error;
			unlinkSync(lock);
		}
	}
	writeFileSync(lock, String(process.pid), { flag: "wx", flush: true });
	const temp = mkdtempSync(join(tmpdir(), "personal-rsi-"));
	const worker = join(temp, "worker.cjs");
	try {
		const started = performance.now();
		const result = await build({
			entryPoints: [join(import.meta.dirname, "worker.ts")],
			bundle: true,
			write: false,
			platform: "node",
			conditions: ["source"],
			format: "cjs",
			logLevel: "error",
		});
		const code = result.outputFiles[0].contents;
		writeFileSync(worker, code);
		if (!existsSync(join(dir, "setup.json"))) put(dir, "setup.json", { bundleWallMs: performance.now() - started });
		const { groups, labels } = register();
		const split = (part: "development" | "heldOut") =>
			Object.fromEntries(
				groups.flatMap((group) =>
					group[part].map((input) => [input.client.snapshot, labels[input.client.snapshot]]),
				),
			);
		loadOrPut(dir, "labels-development.json", split("development"));
		loadOrPut(dir, "labels-heldOut.json", split("heldOut"));
		loadOrPut(dir, "plan.json", {
			schema: 2,
			scope: "synthetic",
			seed: "week5-02",
			concurrency: 1,
			feeStatus: "zero_requests",
			denominators: groups.map((group) => ({
				group: group.id,
				development: positives(group, "development", labels),
				heldOut: positives(group, "heldOut", labels),
			})),
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			worker: digest(Buffer.from(code)),
			implementation: implementation(),
			budget,
			actions,
			p0,
			groups,
			labels: { development: filePin(dir, "labels-development.json"), heldOut: filePin(dir, "labels-heldOut.json") },
		});
		const start = performance.now();
		const resumed = readdirSync(dir).some((name) => name.startsWith("reserve-"));
		const report = calculate(dir, worker);
		if (!existsSync(join(dir, "timing.json")))
			put(dir, "timing.json", { experimentWallMs: resumed ? null : performance.now() - start });
		loadOrPut(dir, "results.json", report);
		const pin = seal(dir);
		return { pin, report: replay(dir, pin) };
	} finally {
		if (existsSync(worker)) unlinkSync(worker);
		rmdirSync(temp);
		unlinkSync(lock);
	}
}

if (import.meta.main) {
	const [command, directory, pin] = process.argv.slice(2);
	assert(
		directory && ((command === "run" && !pin) || (command === "replay" && pin)),
		"main.ts run DIR | replay DIR PIN",
	);
	const dir = resolve(directory);
	if (command === "run") {
		const result = await run(dir);
		console.log(
			JSON.stringify({ pin: result.pin, summary: result.report.summary, retained: result.report.retained }),
		);
	} else {
		const report = replay(dir, pin);
		console.log(JSON.stringify({ pin, summary: report.summary, retained: report.retained }));
	}
}
