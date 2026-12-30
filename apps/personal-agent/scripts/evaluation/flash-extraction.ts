// Cross both inference policies with both verifiers. Verification never makes a model request.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flashModel } from "../../src/agent/model.ts";
import type { VerificationVersion } from "../../src/agent/verification.ts";
import { type ResponseRecord, requestExtraction } from "./extract-request.ts";
import { expected, responseRecord, scoreStudy } from "./extraction.ts";
import { loadStudy, type Study, sha } from "./inputs.ts";

const parent = join(import.meta.dirname, "../../experiments/glm-53/continuation");
const variants = ["baseline", "optimized"] as const;
type Variant = (typeof variants)[number];

function plan(study: Study) {
	const inputs = expected(study);
	assert.deepEqual(inputs, JSON.parse(readFileSync(join(parent, "extraction/expected-runs.json"), "utf8")));
	const rows = inputs.flatMap((input, index) => {
		const order = index % 2 === 0 ? variants : variants.toReversed();
		return order.map((variant) => ({
			...input,
			variant,
			thinkingBudget: variant === "optimized" ? 1024 : null,
			idleMs: variant === "optimized" ? 45000 : null,
		}));
	});
	return { model: flashModel, temperature: 0, retries: 0, schema: "original", rows };
}

function summarize(study: Study, responses: ResponseRecord[], version: VerificationVersion) {
	const { groups, results, downstream, excerpts, sealed } = scoreStudy(study, responses, version);
	const rows = results.map(({ id, status, B, C, effects, observation }, i) => ({
		id,
		status,
		reason: responses[i].reason,
		durationMs: responses[i].durationMs,
		raw: B && { tp: B.tp, fp: B.fp, fn: B.fn },
		checked: C && { tp: C.tp, fp: C.fp, fn: C.fn },
		effects,
		issues: observation.upstreamIssues,
		accepted: observation.C,
	}));
	const hits = rows.reduce((n, r) => n + (r.raw?.tp ?? 0), 0);
	const lost = rows.reduce((n, r) => n + (r.effects?.lost.length ?? 0), 0);
	return {
		version,
		groups,
		rows,
		hits,
		lost,
		falseRejectionRate: hits ? lost / hits : null,
		downstream: downstream.map(({ arm, overall }) => ({ arm, overall })),
		excerpts: excerpts.map(({ id, hits, impact }) => ({ id, hits, impact })),
		sealed,
	};
}

export function cross(study: Study, responses: ResponseRecord[]) {
	return { legacy: summarize(study, responses, "clauses-1"), revised: summarize(study, responses, "clauses-2") };
}

function parseResponse(value: unknown) {
	assert(responseRecord.check(value), "Invalid extraction response");
	return value;
}

function lines(directory: string) {
	return readFileSync(join(directory, "attempts.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

// Only the previously observed outputs enter this regression. Missing diagnostic inputs are not failures.
export async function replayPreviousHost() {
	const study = await loadStudy();
	return ["extraction", "diagnostic"].map((batch) => {
		const records = lines(join(parent, batch)).map(parseResponse);
		const responses = study.samples.map(
			({ id }): ResponseRecord =>
				records.find((r) => r.id === id) ?? {
					id,
					status: "not_run",
					reason: "not_in_diagnostic",
					candidate: null,
					usage: null,
					httpStatus: null,
					durationMs: null,
				},
		);
		assert.equal(records.length, responses.filter((r) => r.status !== "not_run").length);
		const { legacy, revised } = cross(study, responses);
		const changes = legacy.rows.flatMap((old, i) => {
			const current = revised.rows[i];
			if (
				!old.checked ||
				!current.checked ||
				(old.checked.tp === current.checked.tp && old.checked.fp === current.checked.fp)
			)
				return [];
			return [{ id: old.id, before: old.checked, after: current.checked, accepted: current.accepted }];
		});
		return { batch, hits: legacy.hits, beforeLost: legacy.lost, afterLost: revised.lost, changes };
	});
}

function compute(directory: string, study: Study) {
	const planned = plan(study);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "expected-runs.json"), "utf8")), planned);
	const rows = lines(directory);
	assert.equal(rows.length, planned.rows.length);
	const arms: Record<Variant, ResponseRecord[]> = { baseline: [], optimized: [] };
	for (const [i, item] of rows.entries()) {
		const { variant, inputSha256, bodySha256, ...value } = item;
		const target = planned.rows[i];
		assert.equal(variant, target.variant);
		assert.match(inputSha256, /^[0-9a-f]{64}$/);
		assert.match(bodySha256, /^[0-9a-f]{64}$/);
		if (i % 2 === 1) assert.equal(inputSha256, rows[i - 1].inputSha256, "Flash input or schema changed");
		const record = parseResponse(value);
		assert.equal(record.id, target.id);
		assert(record.status !== "not_run" && record.durationMs !== null && record.durationMs >= 0);
		arms[target.variant].push(record);
	}
	return { baseline: cross(study, arms.baseline), optimized: cross(study, arms.optimized) };
}

export async function replayFlashExtraction(directory: string) {
	const result = compute(directory, await loadStudy());
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "pairs.json"), "utf8")), result);
	return result;
}

export async function runFlashExtraction(directory: string, key: string, requestForRun: (id: string) => typeof fetch) {
	const study = await loadStudy();
	const planned = plan(study);
	mkdirSync(directory);
	const write = (name: string, data: unknown) =>
		writeFileSync(join(directory, name), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
	write("expected-runs.json", planned);
	for (const [i, row] of planned.rows.entries()) {
		const sample = study.samples[Math.floor(i / 2)];
		const { variant, id } = row;
		const request = requestForRun(`${variant}-${id}`);
		let inputSha256 = "",
			bodySha256 = "";
		const response = await requestExtraction(
			sample,
			key,
			(url, init) => {
				assert(typeof init?.body === "string");
				const { thinking_budget, ...common } = JSON.parse(init.body);
				assert.equal(thinking_budget ?? null, row.thinkingBudget);
				inputSha256 = sha(JSON.stringify(common));
				bodySha256 = sha(init.body);
				return request(url, init);
			},
			"original",
			flashModel,
			variant,
		);
		assert(inputSha256 && bodySha256, "No wire input");
		appendFileSync(
			join(directory, "attempts.jsonl"),
			`${JSON.stringify({ variant, inputSha256, bodySha256, ...response })}\n`,
			{ flush: true },
		);
	}
	write("pairs.json", compute(directory, study));
	return replayFlashExtraction(directory);
}
