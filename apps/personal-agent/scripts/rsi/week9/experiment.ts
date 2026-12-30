// Freeze the arm choices before scoring. Only the initial custodian has a static worker.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { hash, protocol } from "../../../src/evolution/validation.ts";
import { encode, filePin, put, read, verify } from "../archive.ts";
import type { Expected } from "../fixtures.ts";
import { judge } from "../judge.ts";
import { cost, trial } from "../trial.ts";
import { implementation as prior } from "../week8/custodian.ts";
import { type Future, projection, reportOrder, select, type Window } from "./window.ts";

export function implementation() {
	const paths = [
		"window.ts",
		"experiment.ts",
		"custodian.ts",
		"main.ts",
		"../week8/custodian.ts",
		"../../../src/evolution/static.ts",
		"../../../src/evolution/replay.ts",
		"../../../src/evolution/registry.ts",
		"../../../src/evolution/holdouts.ts",
		"../../../src/evolution/checklist.ts",
	];
	return {
		shared: prior(),
		current: Object.fromEntries(paths.map((path) => [path, filePin(import.meta.dirname, path)])),
	};
}

export type Plan = {
	kind: "synthetic-window-v1";
	window: Window;
	future: Future[];
	labels: string;
	worker: string;
	implementation: ReturnType<typeof implementation>;
	environment: { node: string; platform: string; arch: string };
	protocol: typeof protocol;
	positives: number;
	controls: number;
	keys: Record<"owner" | "reviewer", string>;
};

export function openPlan(dir: string, pin: string) {
	const folder = join(dir, "public");
	verify(folder, pin);
	const plan = read<Plan>(folder, "plan.json");
	assert.equal(plan.kind, "synthetic-window-v1");
	assert.deepEqual(plan.implementation, implementation(), "implementation_drift");
	assert.deepEqual(plan.protocol, protocol);
	return plan;
}

export function predict(dir: string, pin: string, plan: Plan, worker?: string) {
	const without = select({ ...plan.window, history: [] });
	const withHistory = select(plan.window);
	const inputs = projection(plan.window, plan.future);
	const folder = join(dir, "predictions");
	const { run, cells } = trial(folder, worker, pin);
	const before = run("without", inputs, without.policy, protocol.wallMs);
	const after = run("with", inputs, withHistory.policy, protocol.wallMs);
	assert.equal(before.kind, "complete");
	assert.equal(after.kind, "complete");
	const usage = cost(cells);
	assert(
		usage.wallExact &&
			usage.workerInvocations === 2 &&
			usage.modelRequests === 0 &&
			usage.externalRuns === 0 &&
			usage.microCny === 0,
	);
	if (worker) {
		put(folder, "usage.json", usage);
		put(
			folder,
			"report.json",
			inputs.map((input) => ({
				id: input.client.snapshot,
				without: reportOrder(input, without.policy),
				withHistory: reportOrder(input, withHistory.policy),
			})),
		);
	}
	assert.deepEqual(read(folder, "usage.json"), usage, "cost_drift");
	assert.deepEqual(
		readdirSync(folder)
			.filter((name) => name !== "seal.json")
			.sort(),
		["cell-with.json", "cell-without.json", "report.json", "reserve-with.json", "reserve-without.json", "usage.json"],
	);
	return { without, withHistory, inputs, before, after, usage };
}

// No worker path here. Sealed costs, input order, case IDs and label denominators must all agree.
export function calculate(dir: string, pin: string, root: string) {
	const plan = openPlan(dir, pin);
	const folder = join(dir, "predictions");
	verify(folder, root);
	const { without, withHistory, inputs, before, after, usage } = predict(dir, pin, plan);
	const orders = read<
		{ id: string; without: ReturnType<typeof reportOrder>; withHistory: ReturnType<typeof reportOrder> }[]
	>(folder, "report.json");
	assert.deepEqual(
		orders.map((row) => row.id),
		inputs.map((input) => input.client.snapshot),
	);
	const ranking = orders.map((row, i) => {
		const positions = (cell: typeof before) =>
			cell.rows[i].sites.map(({ file, line, column, kind }) => ({ file, line, column, kind }));
		return {
			id: row.id,
			withoutChanged: !isDeepStrictEqual(row.without, positions(before)),
			withChanged: !isDeepStrictEqual(row.withHistory, positions(after)),
		};
	});
	const labelsDir = join(dir, "private");
	verify(labelsDir, plan.labels);
	const labels = read<Record<string, Expected>>(labelsDir, "labels.json");
	assert.deepEqual(Object.keys(labels).sort(), inputs.map((i) => i.client.snapshot).sort(), "label_roster");
	const score = judge("callTop3", inputs, labels, before, after);
	assert(score.outcome !== "incomplete");
	assert.equal(score.metrics.base.callTop3.denominator, plan.positives);
	assert.equal(inputs.length - plan.positives, plan.controls);
	assert(plan.positives > 0 && plan.controls > 0);
	const result = {
		without,
		withHistory,
		usage,
		score,
		reportOnly: { packagePair: false, format: "skipped", ranking },
	};
	const summary = {
		kind: plan.kind,
		public: pin,
		predictions: root,
		private: plan.labels,
		result: hash(encode(result)),
		optimizer: protocol.optimizer,
		parent: protocol.parent,
		primary: protocol.primary,
		positives: plan.positives,
		controls: plan.controls,
		without: score.metrics.base.callTop3.numerator,
		withHistory: score.metrics.next.callTop3.numerator,
		newErrors: score.rows.reduce((n, row) => n + row.addedErrors.length, 0),
		lostHits: score.rows.reduce((n, row) => n + row.lostHits.length, 0),
		decision: score.outcome,
		usage,
	};
	return { result, summary, plan };
}
