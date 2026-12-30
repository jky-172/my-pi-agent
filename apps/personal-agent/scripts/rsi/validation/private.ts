// Reviewers fill the private copy. Only its commitment and the two denominators leave this step.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { hash, protocol } from "../../../src/evolution/validation.ts";
import { encode, filePin, put, read, seal, verify } from "../archive.ts";
import type { Expected } from "../fixtures.ts";
import type { Input } from "../policy.ts";
import { material } from "../week8/material.ts";

type Review = Expected & {
	reviewerId: string;
	specification: string;
	scanScope: string;
	callsComplete: boolean;
	nonCallEvidence: string[];
	riskEvidence: string;
	uncertainties: string[];
	reviewRecord: string;
};
type Form = { snapshot: string; inputSha256: string; privateReview: Review };
export type Plan = {
	kind: "synthetic" | "development";
	screen: string;
	labels: string;
	positives: number;
	controls: number;
	inputs: Input[];
	implementation: Record<string, string>;
	protocol: typeof protocol;
};

export function implementation() {
	const files = [
		"target.ts",
		"sandbox.py",
		"screen.ts",
		"collect.py",
		"private.ts",
		"run.ts",
		"report.ts",
		"../archive.ts",
		"../judge.ts",
		"../trial.ts",
		"../../npm-p0/week3/score.ts",
		"../../npm-p0/week4/releases.ts",
		"../../npm-p0/week4/pilot.py",
		"../../npm-p0/week3-supplement/materials.py",
		"../../npm-p0/week3/screen-groups.ts",
		"../../../src/analysis/frozen-program.ts",
		"../../../src/evolution/policy.ts",
		"../../npm-p0/isolate.py",
		"../../npm-p0/prepare.py",
		"../../../src/analysis/call-index.ts",
		"../../../src/analysis/package-api.ts",
		"../../../src/evolution/static.ts",
		"../../../src/evolution/validation.ts",
	];
	return Object.fromEntries(files.map((f) => [f, filePin(import.meta.dirname, f)]));
}

export function reviewLabels(inputs: Input[], forms: Form[]) {
	assert.equal(forms.length, inputs.length, "review_count");
	const labels: Record<string, Expected> = {};
	const text = (s: unknown) => typeof s === "string" && s.trim().length > 0;
	for (const [i, input] of inputs.entries()) {
		const { client } = input;
		const { snapshot, inputSha256, privateReview: r } = forms[i];
		assert.match(snapshot, /^[a-f0-9]{64}$/);
		assert(
			snapshot === client.snapshot && inputSha256 === hash(encode(input)) && !Object.hasOwn(labels, snapshot),
			"review_binding",
		);
		assert(
			[r.reviewerId, r.specification, r.scanScope, r.riskEvidence, r.reviewRecord].every(text),
			"review_evidence",
		);
		assert(
			r.callsComplete === true &&
				Array.isArray(r.uncertainties) &&
				!r.uncertainties.length &&
				typeof r.risk === "boolean",
			"incomplete_truth",
		);
		assert(
			Array.isArray(r.calls) &&
				Array.isArray(r.nonCallEvidence) &&
				(r.calls.length || (r.nonCallEvidence.length && r.nonCallEvidence.every(text))),
			"control_evidence",
		);
		const seen = new Map<string, Set<number>>();
		for (const site of r.calls) {
			const { file, line, column, kind, entry, exportName, members } = site;
			assert.equal(kind, "call");
			assert(Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column > 0, "position");
			const source = client.files.find((f) => f.file === file)?.source.split(/\r\n?|\n/)[line - 1];
			assert(source && column <= source.length, "location_outside_input");
			assert(
				text(exportName) &&
					(entry === input.name || entry.startsWith(`${input.name}/`)) &&
					Array.isArray(members) &&
					members.every(text),
				"binding",
			);
			const key = `${file}\0${line}`;
			const columns = seen.get(key) ?? new Set();
			assert(!columns.has(column), "duplicate_call");
			columns.add(column);
			seen.set(key, columns);
		}
		labels[snapshot] = { calls: r.calls, risk: r.risk };
	}
	return labels;
}

function freeze(out: string, plan: Omit<Plan, "labels" | "implementation" | "protocol">, references: unknown) {
	const { inputs, positives, controls } = plan;
	assert(
		[positives, controls].every((n) => Number.isSafeInteger(n) && n > 0) &&
			positives + controls === inputs.length &&
			inputs.length <= 10000,
		"denominators",
	);
	mkdirSync(out, { mode: 0o700 });
	const vault = join(out, "private"),
		folder = join(out, "public");
	mkdirSync(vault, { mode: 0o700 });
	mkdirSync(folder, { mode: 0o700 });
	put(vault, "references.json", references);
	put(folder, "plan.json", { ...plan, implementation: implementation(), protocol, labels: seal(vault) });
	return seal(folder);
}

export function prepare(
	screen: string,
	pin: string,
	reviewDir: string,
	positives: number,
	controls: number,
	out: string,
) {
	verify(screen, pin);
	const audit = read<{ mode: string; audit: { reasons: string[]; provenance: unknown }[] }>(screen, "screen.json");
	assert.equal(audit.mode, "fetch", "development_cache");
	const inputs = read<Input[]>(screen, "inputs.json");
	const review = read<{ pin: string; forms: (Form & { provenance: unknown })[] }>(reviewDir, `review-${pin}.json`);
	assert.equal(review.pin, pin, "review_drift");
	assert.deepEqual(
		review.forms.map((f) => f.provenance),
		audit.audit.filter((r) => !r.reasons.length).map((r) => r.provenance),
		"review_order",
	);
	const labels = reviewLabels(inputs, review.forms);
	assert.equal(Object.values(labels).filter((label) => label.calls.length).length, positives, "positive_drift");
	return freeze(out, { kind: "development", screen: pin, inputs, positives, controls }, review.forms);
}

export function synthetic(out: string) {
	const { inputs, labels } = material();
	return freeze(out, { kind: "synthetic", screen: "week-8", inputs, positives: 2, controls: 2 }, labels);
}

export function openPlan(out: string, pin: string) {
	const folder = join(out, "public");
	verify(folder, pin);
	const plan = read<Plan>(folder, "plan.json");
	assert(plan.kind === "synthetic" || plan.kind === "development", "mode");
	assert.deepEqual(plan.implementation, implementation(), "implementation_drift");
	assert.deepEqual(plan.protocol, protocol, "protocol_drift");
	assert.equal(new Set(plan.inputs.map((i) => i.client.snapshot)).size, plan.inputs.length, "duplicate_case");
	return plan;
}

export function openLabels(out: string, plan: Plan) {
	const dir = join(out, "private");
	verify(dir, plan.labels);
	const labels =
		plan.kind === "synthetic"
			? read<Record<string, Expected>>(dir, "references.json")
			: reviewLabels(plan.inputs, read<Form[]>(dir, "references.json"));
	assert.deepEqual(Object.keys(labels).sort(), plan.inputs.map((i) => i.client.snapshot).sort(), "label_roster");
	return labels;
}
