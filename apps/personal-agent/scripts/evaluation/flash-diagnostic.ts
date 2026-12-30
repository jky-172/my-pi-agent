// Post-hoc Flash probe. Omit one wire constraint on the same nine optimized requests, never on the host.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flashModel } from "../../src/agent/model.ts";
import { requireCandidate } from "../../src/agent/verification.ts";
import { planFor, quoteField, type ResponseRecord, requestExtraction, withoutQuotePattern } from "./extract-request.ts";
import { responseRecord } from "./extraction.ts";
import { cross, replayFlashExtraction } from "./flash-extraction.ts";
import { loadStudy, type Study, sha } from "./inputs.ts";

const originalSchema = requireCandidate({}).response_format.json_schema.schema;
const diagnosticSchema = withoutQuotePattern({}).response_format.json_schema.schema;
const variant = "optimized";

function attempts(directory: string) {
	return readFileSync(join(directory, "attempts.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => {
			const { variant, inputSha256, bodySha256, ...response }: Record<string, unknown> = JSON.parse(line);
			assert(variant === "baseline" || variant === "optimized");
			assert(typeof inputSha256 === "string" && typeof bodySha256 === "string");
			assert(responseRecord.check(response) && response.status !== "not_run");
			assert(response.durationMs !== null && response.durationMs >= 0);
			assert.match(inputSha256, /^[a-f0-9]{64}$/);
			assert.match(bodySha256, /^[a-f0-9]{64}$/);
			return { variant, inputSha256, bodySha256, response };
		});
}

async function prepare(directory: string) {
	const study = await loadStudy();
	const primary = join(directory, "../extraction");
	await replayFlashExtraction(primary);
	const previous = attempts(primary).filter((r) => r.variant === variant && r.response.id !== "execa");
	const samples = study.samples.filter((s) => s.cohort !== "execa");
	const rows = samples.map(planFor);
	const prior = join(import.meta.dirname, "../../experiments/glm-53/continuation/diagnostic/expected-runs.json");
	const { modelId, ...protocol } = JSON.parse(readFileSync(prior, "utf8"));
	assert.equal(modelId, "zai-org/GLM-5.3");
	const experiment = {
		mode: "paired",
		treatment: "omit evidenceSnippet.pattern on the wire only",
		originalHash: sha(JSON.stringify(originalSchema)),
		schemaHash: sha(JSON.stringify(diagnosticSchema)),
		rows,
	};
	assert.deepEqual(experiment, protocol);
	const changed = structuredClone(originalSchema);
	assert.equal(quoteField(changed).pattern, "\\S");
	delete quoteField(changed).pattern;
	assert.deepEqual(changed, diagnosticSchema);
	assert.equal(rows.length, 9);
	assert.deepEqual(
		previous.map((p) => p.response.id),
		rows.map((r) => r.id),
	);
	const plan = {
		...experiment,
		mode: "posthoc",
		model: flashModel,
		variant,
		temperature: 0,
		retries: 0,
		thinkingBudget: 1024,
		idleMs: 45000,
		rows: rows.map((row, i) => ({
			...row,
			inputSha256: previous[i].inputSha256,
			originalBodySha256: previous[i].bodySha256,
		})),
	};
	return { plan, samples, study, previous };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

function counts(records: ResponseRecord[]) {
	const items = records.flatMap((r) => r.candidate?.changes ?? []);
	return {
		planned: records.length,
		parsed: records.filter((r) => r.status === "completed").length,
		claims: items.length,
		singleCharacter: items.filter((c) => c.evidenceSnippet.length === 1).length,
	};
}

function summarize(study: Study, records: ResponseRecord[]) {
	// The shared scorer requires the ten-row study. Execa contributes no observations or denominators here.
	const { legacy, revised } = cross(
		study,
		study.samples.map(({ id }): ResponseRecord => {
			if (id === "execa")
				return {
					id,
					status: "not_run",
					reason: "outside_probe",
					candidate: null,
					durationMs: null,
					usage: null,
					httpStatus: null,
				};
			const record = records.find((r) => r.id === id);
			assert(record);
			return record;
		}),
	);
	for (const arm of [legacy, revised]) {
		arm.groups = arm.groups.filter((g) => g.name !== "execa");
		arm.rows = arm.rows.filter((r) => r.id !== "execa");
	}
	return { ...counts(records), legacy, revised };
}

function compute(directory: string, { study, previous, plan }: Prepared) {
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "expected-runs.json"), "utf8")), plan);
	const rows = attempts(directory);
	assert.equal(rows.length, plan.rows.length);
	const original = summarize(
		study,
		previous.map((p) => p.response),
	);
	const pairs = rows.map(({ variant: policy, inputSha256, bodySha256, response }, i) => {
		const target = plan.rows[i];
		assert.equal(response.id, target.id);
		assert.equal(policy, variant);
		assert.equal(inputSha256, target.inputSha256, "Flash diagnostic input drift");
		assert.notEqual(bodySha256, target.originalBodySha256);
		const before = previous[i].response;
		return {
			id: target.id,
			bodySha256,
			original: { status: before.status, reason: before.reason, ...counts([before]) },
			diagnostic: { status: response.status, reason: response.reason, ...counts([response]) },
		};
	});
	const diagnostic = summarize(
		study,
		rows.map((r) => r.response),
	);
	const both = rows.flatMap(({ response }, i) => (response.candidate && previous[i].response.candidate ? [i] : []));
	const matched = {
		ids: both.map((i) => rows[i].response.id),
		original: counts(both.map((i) => previous[i].response)),
		diagnostic: counts(both.map((i) => rows[i].response)),
	};
	return { original, diagnostic, pairs, matched };
}

export async function replayFlashDiagnostic(directory: string) {
	const result = compute(directory, await prepare(directory));
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "pairs.json"), "utf8")), result);
	return result;
}

export async function runFlashDiagnostic(directory: string, key: string, requestForRun: (id: string) => typeof fetch) {
	const setup = await prepare(directory);
	mkdirSync(directory);
	const write = (name: string, data: unknown) =>
		writeFileSync(join(directory, name), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
	write("expected-runs.json", setup.plan);
	for (const [i, sample] of setup.samples.entries()) {
		const target = setup.plan.rows[i];
		const request = requestForRun(`${variant}-${target.id}`);
		let bodySha256 = "";
		const response = await requestExtraction(
			sample,
			key,
			(url, init) => {
				assert(!bodySha256 && typeof init?.body === "string");
				const body = JSON.parse(init.body);
				const schema = body.response_format.json_schema;
				assert.deepEqual(schema.schema, diagnosticSchema);
				// Restore the original field order as well as its regex before comparing the exact primary payload.
				schema.schema = originalSchema;
				const { thinking_budget, ...common } = body;
				assert.equal(thinking_budget, setup.plan.thinkingBudget);
				assert.equal(sha(JSON.stringify(common)), target.inputSha256);
				assert.equal(sha(JSON.stringify(body)), target.originalBodySha256);
				bodySha256 = sha(init.body);
				return request(url, init);
			},
			"diagnostic",
			flashModel,
			variant,
		);
		assert(bodySha256, "Flash diagnostic wire validation failed");
		const attempt = { variant, inputSha256: target.inputSha256, bodySha256, ...response };
		appendFileSync(join(directory, "attempts.jsonl"), `${JSON.stringify(attempt)}\n`, { flush: true });
	}
	write("pairs.json", compute(directory, setup));
	return replayFlashDiagnostic(directory);
}
