// Commit to an unchanged detector and separate synthetic cases before inspecting their wording or results.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { explainDigest } from "../week3-explain/replay.ts";
import { type Context, inspect } from "./guard.ts";
import { corpus, folder } from "./source.ts";

type Probe = {
	id: string;
	caseId: string;
	stage: "static" | "public";
	support: string;
	conflict: string;
	reason: string;
};
export type Samples = ReturnType<typeof corpus>;

function plan() {
	const code = [
		"source.ts",
		"guard.ts",
		"challenge.ts",
		"../week3-explain/replay.ts",
		"../week3-explain/refine.ts",
		"../week3-explain/consistency.ts",
	];
	const probes = hash(safeRead(folder, "probes.json"));
	const reviews = hash(safeRead(folder, "assessments.jsonl"));
	assert.equal(probes, "d4ffe9469248e9fb086cc1a7049d7dc923326a86823f28e5e9d8002012b74fe6");
	assert.equal(reviews, "ab616fd907380550987ce8983ec16416e941f4a0cb9bac08f9faf137da422b4c");
	return {
		parent: explainDigest,
		probes,
		reviews,
		protocol: hash(safeRead(folder, "protocol.md")),
		code: Object.fromEntries(code.map((f) => [f, hash(readFileSync(join(import.meta.dirname, f)))])),
	};
}

export function challenge(samples: Samples, detector: (ctx: Context) => ReturnType<typeof inspect>) {
	const probes: Probe[] = JSON.parse(safeRead(folder, "probes.json"));
	assert.equal(probes.length, 14);
	assert.equal(new Set(probes.map((p) => p.id)).size, 14);
	const rows = probes.map(({ id, caseId, stage, support, conflict, reason }) => {
		assert(id && reason && support && conflict && support !== conflict);
		const r = samples.find((s) => s.caseId === caseId && s.stage === stage && s.model === "flash");
		assert(r);
		const evaluate = (explanation: string) =>
			detector({ item: r.item, p: r.p, logs: r.logs, choice: { ...r.choice, explanation } });
		const positive = evaluate(support);
		const negative = evaluate(conflict);
		return {
			id,
			caseId,
			stage,
			context: r.id,
			support: positive,
			conflict: negative,
			passed: positive.status === "consistent" && negative.status === "conflict",
		};
	});
	return {
		pairs: rows.length,
		passed: rows.filter((r) => r.passed).length,
		supportedShown: rows.filter((r) => r.support.status === "consistent").length,
		directConflicts: rows.filter((r) => r.conflict.status === "conflict").length,
		leaked: rows.filter((r) => r.conflict.status === "consistent").length,
		rows,
	};
}

export function first(samples: Samples, anchor: string, mode: "archive" | "verify") {
	const raw = safeRead(folder, "plan.json");
	assert.equal(hash(raw), anchor, "wrong_initial_plan");
	assert.deepEqual(JSON.parse(raw), plan(), "first_detector_changed");
	const result = challenge(samples, inspect);
	if (mode === "archive") publish(folder, "first.json", result);
	assert.deepEqual(JSON.parse(safeRead(folder, "first.json")), result, "first_challenge_drift");
	return result;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "freeze") {
		publish(folder, "plan.json", plan());
		console.log(hash(safeRead(folder, "plan.json")));
	} else {
		assert(args.length === 2 && args[0] === "archive");
		const { rows, ...summary } = first(corpus(), args[1], "archive");
		console.log(summary, rows.length, hash(safeRead(folder, "first.json")));
	}
}
