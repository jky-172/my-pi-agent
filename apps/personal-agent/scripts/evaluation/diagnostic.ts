// Post-hoc paired probe. A separate budget and files prevent these outputs replacing the primary run.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requireCandidate } from "../../src/agent/verification.ts";
import { campaignLimit } from "./budget.ts";
import {
	type ExtractionModel,
	planFor,
	quoteField,
	type ResponseRecord,
	requestExtraction,
	withoutQuotePattern,
} from "./extract-request.ts";
import { replayExtraction, scoreStudy } from "./extraction.ts";
import { loadStudy, type Study, sha } from "./inputs.ts";

function plan(study: Study, modelId: ExtractionModel = "Qwen/Qwen3-8B") {
	const scopes = study.samples.filter((s) => s.cohort !== "execa");
	const schema = withoutQuotePattern({}).response_format.json_schema.schema;
	const original = structuredClone(requireCandidate({}).response_format.json_schema.schema);
	const originalHash = sha(JSON.stringify(original));
	assert.equal(quoteField(original).pattern, "\\S");
	delete quoteField(original).pattern;
	assert.deepEqual(original, schema);
	return {
		mode: modelId === "Qwen/Qwen3-8B" ? "posthoc" : "paired",
		...(modelId === "zai-org/GLM-5.3" && { modelId }),
		treatment: "omit evidenceSnippet.pattern on the wire only",
		originalHash,
		schemaHash: sha(JSON.stringify(schema)),
		rows: scopes.map(planFor),
	};
}

async function analyze(study: Study, base: string, records: ResponseRecord[]) {
	const primary = await replayExtraction(base);
	assert.deepEqual(
		records.map((r) => r.id),
		plan(study).rows.map((r) => r.id),
	);
	const trial = scoreStudy(
		study,
		study.samples.map((s) => {
			const row = records.find((r) => r.id === s.id);
			if (row) return row;
			assert.equal(s.cohort, "execa");
			return {
				id: s.id,
				status: "not_run",
				reason: "outside_probe",
				usage: null,
				httpStatus: null,
				durationMs: null,
				candidate: null,
			};
		}),
	);
	function counts(changes: ResponseRecord["candidate"]) {
		const items = changes?.changes ?? [];
		return { claims: items.length, singleCharacter: items.filter((c) => c.evidenceSnippet.length === 1).length };
	}
	const source: ResponseRecord[] = readFileSync(join(base, "attempts.jsonl"), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const comparisons = records.map((record) => {
		const before = source.find((r) => r.id === record.id);
		assert(before);
		const index = study.samples.findIndex((s) => s.id === record.id);
		const delta = (r: (typeof trial.results)[number]) => ({ B: r.B?.tp ?? null, C: r.C?.tp ?? null });
		return {
			id: record.id,
			original: { status: before.status, ...counts(before.candidate), ...delta(primary.results[index]) },
			diagnostic: { status: record.status, ...counts(record.candidate), ...delta(trial.results[index]) },
		};
	});
	return {
		comparisons,
		groups: trial.groups.filter((g) => g.name !== "execa"),
		results: trial.results.filter((r) => r.id !== "execa"),
		excerpts: trial.excerpts,
		downstream: trial.downstream.slice(1),
	};
}
export async function replayDiagnostic(root: string, modelId: ExtractionModel = "Qwen/Qwen3-8B") {
	const dir = join(root, "diagnostic");
	const read = (file: string) => readFileSync(join(dir, file), "utf8");
	const study = await loadStudy();
	assert.deepEqual(plan(study, modelId), JSON.parse(read("expected-runs.json")));
	const records = read("attempts.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	const result = await analyze(study, join(root, "extraction"), records);
	assert.deepEqual(result, JSON.parse(read("pairs.json")));
	return result;
}
export async function runDiagnostic(
	root: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	modelId: ExtractionModel = "Qwen/Qwen3-8B",
	priorRequests = 0,
) {
	const study = await loadStudy();
	const dir = join(root, "diagnostic");
	const write = (file: string, data: unknown) =>
		writeFileSync(join(dir, file), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
	const base = join(root, "extraction");
	const primary = await replayExtraction(base);
	const claims = primary.results.flatMap((r) => r.observation.B ?? []);
	// The GLM comparison is scheduled independently of what the first arm predicts.
	if (modelId === "Qwen/Qwen3-8B")
		assert(claims.length && claims.every((c) => c.evidenceSnippet.length === 1), "No single-character collapse");
	// Freeze all nine single-release inputs before sending, irrespective of the outcome of individual original calls.
	const expected = plan(study, modelId);
	const previous = (priorRequests ? ["extraction", "bfcl"] : ["agent", "extraction", "bfcl"]).flatMap((b) =>
		readFileSync(join(root, "ledger", b, "wire.jsonl"), "utf8")
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line)),
	);
	assert(
		previous.every(
			(r) =>
				r.kind === "reserved" || r.kind === "settled" || (modelId === "zai-org/GLM-5.3" && r.kind === "timeout"),
		),
	);
	assert(
		priorRequests + previous.filter((r) => r.kind === "reserved").length + expected.rows.length <=
			(modelId === "zai-org/GLM-5.3" ? 87 : campaignLimit),
		"Campaign ceiling",
	);
	mkdirSync(dir);
	write("expected-runs.json", expected);
	const records: ResponseRecord[] = [];
	for (const sample of study.samples) {
		if (sample.cohort === "execa") continue;
		const row = await requestExtraction(sample, key, requestForRun(sample.id), "diagnostic", modelId);
		records.push(row);
		appendFileSync(join(dir, "attempts.jsonl"), `${JSON.stringify(row)}\n`, { flush: true });
	}
	write("pairs.json", await analyze(study, base, records));
	return replayDiagnostic(root, modelId);
}
