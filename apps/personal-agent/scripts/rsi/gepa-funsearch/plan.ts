// This development replay accepts only the two pinned archives, without formal holdout access.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { actions, budget, enable, p0 } from "../policy.ts";
import { indexInputs } from "./inputs.ts";
import { probe } from "./measure.ts";
import { humanPairs } from "./rules.ts";

export type Plan = Awaited<ReturnType<typeof plan | typeof humanPlan>>;

export function archiveFor(dataset: "dev45" | "multi") {
	return join(import.meta.dirname, "../../../.artifacts", dataset === "dev45" ? "rsi-dev45/run" : "rsi-multi");
}

/** Register both binding scopes and the two orders per scope before receiving any project. */
export async function humanPlan(dataset: string, worker: string) {
	const base = await plan(dataset, 1, worker);
	const implementation = base.implementation;
	for (const file of [
		"rules.ts",
		"bindings.ts",
		"project.ts",
		"human-score.ts",
		"../archive.ts",
		"../../evaluation/claims.ts",
		"../../../src/analysis/frozen-program.ts",
		"../../../src/analysis/import-index.ts",
		"../../../src/analysis/call-index.ts",
		"../../../src/analysis/package-api.ts",
		"../../../src/evolution/static.ts",
	]) {
		implementation[file] = hash("sha256", readFileSync(join(import.meta.dirname, file)));
	}
	return { ...base, schema: 2, policies: humanPairs } as const;
}

export async function plan(dataset: string, repeats: number, worker: string) {
	assert(dataset === "dev45" || dataset === "multi", "unknown_dataset");
	assert(repeats === 1 || (dataset === "dev45" && repeats === 2), "invalid_stress");
	assert.match(worker, /^[a-f0-9]{64}$/);
	const { pin, path, cases } = await indexInputs(dataset, archiveFor(dataset));
	// Same order as competition.controls. Keep its TypeScript compiler out of the prediction host.
	const policies =
		dataset === "dev45"
			? [p0, enable(p0, "commonJsCalls")]
			: [
					p0,
					...actions.flatMap((a, i) => {
						const single = enable(p0, a);
						return [single, ...actions.slice(i + 1).map((b) => enable(single, b))];
					}),
				];
	const files = [
		"run.ts",
		"plan.ts",
		"measure.ts",
		"meter.py",
		"stream.py",
		"inputs.ts",
		"target.ts",
		"predictor.ts",
		"receipts.ts",
		"score.ts",
		"replay.ts",
		"../validation/sandbox.py",
		"../validation/competition.ts",
		"../../../src/evolution/policy.ts",
		"../policy.ts",
		"../judge.ts",
		"../../npm-p0/prepare.py",
		"../../npm-p0/isolate.py",
		"../../npm-p0/week3/score.ts",
	];
	return {
		schema: 1,
		scope: "development",
		dataset,
		pin,
		path,
		cases,
		repeats,
		policies,
		worker,
		implementation: Object.fromEntries(
			files.map((f) => [f, hash("sha256", readFileSync(join(import.meta.dirname, f)))]),
		),
		host: { node: process.version, platform: process.platform, arch: process.arch },
		isolation: probe,
		budget: {
			wallMs: budget.wallMs * repeats,
			modelRequests: 0,
			externalRuns: 0,
			tokens: 0,
			microCny: 0,
			retries: 0,
		},
	} as const;
}
