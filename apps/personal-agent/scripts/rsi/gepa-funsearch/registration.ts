// Bind the entire independent comparison before any hidden prediction. No M0 permissions carry over.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import {
	arr,
	bool,
	compile,
	int,
	lit,
	obj,
	unknown as opaque,
	type Static,
	str,
	union,
} from "@earendil-works/pi-schema";
import { digest } from "../../../src/tools/protocol.ts";
import { encode, filePin } from "../archive.ts";
import { rounds } from "./evolve.ts";
import { type Instruction, initial, readInstruction } from "./instruction.ts";
import { probe } from "./measure.ts";
import { wallMs } from "./pilot.ts";
import { humanPairs, type Rule, readRule, selectHuman } from "./rules.ts";

const version = "independent-gepa/v1";
const count = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const material = obj({ inputs: digest, labels: digest });
const selection = obj({
	id: str(),
	knownTop3: count,
	knownSites: count,
	regressed: bool(),
});
const common = {
	version: lit(version),
	protocol: digest,
	worker: digest,
	roster: digest,
	a: material,
	b: material,
	development: obj({
		archive: digest,
		humanMinutes: count,
		wallMs: count,
		microCny: count,
		candidates: arr(digest, { minItems: 1 }),
		selection: arr(selection, { minItems: 4, maxItems: 4 }),
	}),
	human: opaque(),
	learned: opaque(),
	inherited: opaque(),
};
const schema = union([
	obj({ ...common, kind: lit("synthetic") }),
	obj({ ...common, kind: lit("formal"), evidence: obj({ environment: digest, isolation: digest }) }),
]);
const valid = compile(schema);
export type Registration = Static<typeof schema> & { human: Rule; learned: Rule; inherited: Instruction };

/** Use the same byte encoding as the append-only archive. */
export function pinOf(value: unknown) {
	return hash("sha256", encode(value));
}

/** This fixed policy belongs to the trusted host. A submission can only reference its fingerprint. */
export function protocol() {
	const files = [
		"acceptance.ts",
		"registration.ts",
		"independence.ts",
		"paired.ts",
		"preflight.ts",
		"rehearsal.ts",
		"specimens.ts",
		"adjudicate.ts",
		"transfer.ts",
		"transfer-replay.ts",
		"evolve.ts",
		"reflection.ts",
		"instruction.ts",
		"pilot.ts",
		"development.ts",
		"comparison.ts",
		"practice.ts",
		"search.ts",
		"fitness.ts",
		"rules.ts",
		"bindings.ts",
		"project.ts",
		"predictor.ts",
		"isolate-rule.ts",
		"target.ts",
		"measure.ts",
		"series.ts",
		"series.py",
		"stream.py",
		"meter.py",
		"../archive.ts",
		"../judge.ts",
		"../policy.ts",
		"../validation/sandbox.py",
		"../../npm-p0/prepare.py",
		"../../npm-p0/isolate.py",
		"../../npm-p0/week3/score.ts",
		"../../npm-p0/week3-closeout/seal.ts",
		"../../evaluation/claims.ts",
		"../../../src/evolution/holdouts.ts",
		"../../../src/evolution/static.ts",
		"../../../src/evolution/policy.ts",
		"../../../src/tools/protocol.ts",
		"../../../src/analysis/frozen-program.ts",
		"../../../src/analysis/import-index.ts",
		"../../../src/analysis/call-index.ts",
		"../../../src/analysis/package-api.ts",
	];
	return {
		version,
		sequence: ["A", "B_if_A_passes"],
		unit: ["positive_source", "group"],
		host: { node: process.version, platform: process.platform, arch: process.arch },
		isolation: probe,
		humanPairs,
		initial,
		limits: {
			model: "none",
			sampling: "deterministic",
			rounds,
			candidates: rounds * 2,
			reflections: rounds,
			requests: 0,
			tokens: 0,
			microCny: 0,
			retries: 0,
			externalRuns: 0,
			hiddenPasses: 1,
			practiceMsPerSide: wallMs,
			predictionMsPerSide: wallMs,
		},
		evidence: { minimumGain: 0.05, confidence: 0.95, method: "paired-melded", vetoRegression: true },
		implementation: Object.fromEntries(files.map((file) => [file, filePin(import.meta.dirname, file)])),
	};
}

/** Validate a reopened registration against the local host and the predeclared human selection order. */
export function checkRegistration(value: unknown): asserts value is Registration {
	assert(valid.check(value), "invalid_registration");
	assert.equal(value.protocol, pinOf(protocol()), "protocol_drift");
	const { development } = value;
	const human = selectHuman(development.selection).rule;
	assert.deepEqual(readRule(value.human), human, "human_selection_drift");
	const learned = readRule(value.learned);
	readInstruction(value.inherited);
	const candidates = new Set(development.candidates);
	assert.equal(candidates.size, development.candidates.length, "duplicate_candidate");
	for (const { primary, alternate } of humanPairs) {
		for (const { rule } of [primary, alternate]) assert(candidates.has(pinOf(rule)), "missing_human");
	}
	assert(candidates.has(pinOf(learned)), "missing_finalist");
	const pins = [value.roster, value.a.inputs, value.a.labels, value.b.inputs, value.b.labels, development.archive];
	if (value.kind === "formal") {
		assert(
			development.archive !== pinOf("synthetic-selection-no-training") && development.wallMs > 0,
			"missing_development_evidence",
		);
		pins.push(value.evidence.environment, value.evidence.isolation);
	}
	assert.equal(new Set(pins).size, pins.length, "shared_material");
}
