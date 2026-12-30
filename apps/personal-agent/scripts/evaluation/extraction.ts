// Rerun A and verify the very same B for C. Neither arm has access to labels or downstream code.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compile, int, nullable, num as numeric, obj, oneOf, str } from "@earendil-works/pi-schema";
import { candidateSchema, type VerificationVersion, verifyCandidate } from "../../src/agent/verification.ts";
import { type Change, extractChanges } from "../../src/extraction.ts";
import { replayQuality } from "../score-extraction.ts";
import { classification, effects, type Prediction, rawClaim, reviewFor, ruleClaim, scoreClaims } from "./claims.ts";
import { type ExtractionModel, planFor, type ResponseRecord, requestExtraction } from "./extract-request.ts";
import { loadStudy, type Sample, type Study, sha } from "./inputs.ts";
import { predictPath } from "./path-match.ts";
import { type PathResult, scorePaths } from "./path-score.ts";

const arms = ["A", "B", "C"] as const;
export const responseRecord = compile(
	obj({
		id: str(),
		status: oneOf(["completed", "failed", "not_run"]),
		reason: nullable(str()),
		usage: nullable(obj({ input: int(), output: int(), total: int() }, { open: true })),
		httpStatus: nullable(int()),
		durationMs: nullable(numeric()),
		candidate: nullable(candidateSchema),
	}),
);

// Archived experiments were scored with clauses-1, including their historical Execa runs.
export function extract(sample: Sample, response: ResponseRecord, version: VerificationVersion = "clauses-1") {
	assert.equal(response.id, sample.id);
	assert.equal(response.status === "completed", response.candidate !== null);
	const { evidence } = sample;
	const A = evidence.releases.flatMap((r) => extractChanges(r.release, evidence.packageName));
	const candidate = response.candidate;
	const checked = candidate ? verifyCandidate(candidate, evidence, version) : null;
	return {
		A,
		B: candidate?.changes ?? null,
		C: checked?.changes ?? null,
		independent: checked?.independentSymbols ?? null,
		coverage: checked?.coverage ?? null,
		issues: checked?.issues ?? null,
		upstreamIssues: checked?.issues.filter((i) => i !== "missing_usage_query") ?? null,
	};
}

function evaluate(study: Study, sample: Sample, response: ResponseRecord, version: VerificationVersion = "clauses-1") {
	const observation = extract(sample, response, version);
	const review = reviewFor(study, sample);
	const a = observation.A.map(ruleClaim);
	const b = observation.B?.map(rawClaim);
	const c = observation.C?.map(ruleClaim);
	const A = scoreClaims(sample, review, a);
	const B = b ? scoreClaims(sample, review, b) : null;
	const C = c ? scoreClaims(sample, review, c) : null;
	return {
		id: sample.id,
		repository: sample.evidence.repository,
		cohort: sample.cohort,
		status: response.status,
		review,
		observation,
		A,
		B,
		C,
		effects: B && C && b && c ? effects(A, B, C, b, c) : null,
	};
}
type Result = ReturnType<typeof evaluate>;

// Untrusted B enters only the in-memory matcher. Coordinates are not inferred from expected changes.
// A zero position denotes an unlocated proposal in this projection, never a business evidence record.
function forMatcher(c: Prediction): Change {
	const { releaseId, changeType, quote: evidenceSnippet, exportName, importPath } = c;
	const common = { releaseId, evidenceSnippet, sourceLocation: { line: 0, column: 0 } };
	if (!exportName || changeType === "other" || changeType === "planned_removal")
		return { ...common, changeType: "other", evidenceLevel: "insufficient", reason: "missing_export_name" };
	if (!importPath || changeType === "behavior")
		return { ...common, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	return {
		...common,
		changeType,
		exportName,
		importPath,
		evidenceLevel: "path_verified",
		reason: "explicit_import_path",
	};
}

function fanOut(study: Study, results: Result[], arm: (typeof arms)[number]) {
	const map = new Map<string, PathResult>();
	for (const [i, row] of study.rows.entries()) {
		const r = results.find((item) => item.id === study.downstream[i]);
		assert(r);
		const o = r.observation;
		const changes = arm === "B" ? o.B?.map((p) => forMatcher(rawClaim(p))) : o[arm];
		const prediction = changes
			? predictPath(study.prepared[i], changes)
			: r.status === "not_run"
				? "not_run"
				: "failed";
		map.set(row.caseId, prediction);
	}
	const byRepository = [...new Set(study.rows.map((r) => r.groupId))].map((repository) => ({
		repository,
		score: scorePaths(
			study.rows.filter((r) => r.groupId === repository),
			map,
		),
	}));
	return { arm, observations: Object.fromEntries(map), overall: scorePaths(study.rows, map), byRepository };
}

function cohort(rows: Result[], arm: (typeof arms)[number]) {
	const scored = rows.flatMap((r) => r[arm] ?? []);
	const planned = rows.reduce((sum, r) => sum + r.review.targets.length, 0);
	const base = { arm, inputs: rows.length, valid: scored.length, planned };
	if (!scored.length)
		return {
			...base,
			status: rows.every((r) => r.status === "not_run") ? "not_run" : "failed",
			fullRecall: rows.some((r) => r.status === "failed") && planned ? 0 : null,
		};
	const tp = scored.reduce((n, r) => n + r.tp, 0),
		fp = scored.reduce((n, r) => n + r.fp, 0);
	return {
		...base,
		status: scored.length === rows.length ? "complete" : "partial",
		...classification(tp, fp, planned - tp),
		fullRecall: planned ? tp / planned : null,
		unscored: scored.reduce((n, r) => n + r.unscored, 0),
		fullyReviewed: rows.every((r) => r.review.complete),
	};
}

export function scoreStudy(study: Study, responses: ResponseRecord[], version: VerificationVersion = "clauses-1") {
	assert.deepEqual(
		responses.map((r) => r.id),
		study.samples.map((s) => s.id),
		"Unexpected response plan",
	);
	const results = study.samples.map((s, i) => evaluate(study, s, responses[i], version));
	const legacy = replayQuality(study.prior);
	const execa = study.samples.find((s) => s.id === "execa");
	assert(execa);
	const history = study.prior.runs.map((run, i) => {
		const row = evaluate(study, execa, {
			id: execa.id,
			status: run.status,
			candidate: run.B,
			usage: null,
			reason: run.reason ?? null,
			httpStatus: run.httpStatus ?? null,
			durationMs: null,
		});
		return {
			prompt: run.promptVersion,
			status: run.status,
			reason: run.reason ?? null,
			coverage: row.observation.coverage,
			positionOnly: legacy.replay[i].rules.summary,
			A: row.A,
			B: row.B,
			C: row.C,
			effects: row.effects,
		};
	});
	const groups = ["development", "execa", "public"].map((name) => ({
		name,
		arms: arms.map((arm) =>
			cohort(
				results.filter((r) => r.cohort === name),
				arm,
			),
		),
	}));
	const downstream = arms.map((arm) => fanOut(study, results, arm));
	const excerpts = study.locations.map((l) => {
		const r = results.find((item) => item.id === l.id);
		assert(r);
		const o = r.observation;
		const candidates = { A: o.A.map(ruleClaim), B: o.B?.map(rawClaim) ?? null, C: o.C?.map(ruleClaim) ?? null };
		const hits = arms.map((arm) => {
			const claims = candidates[arm];
			return {
				arm,
				locations: claims
					? l.index.imports.filter((p) =>
							claims.some(
								(c) =>
									c.releaseId === l.releaseId &&
									(c.changeType === "removal" || c.changeType === "breaking") &&
									c.exportName === p.exportName &&
									c.importPath === p.importPath,
							),
						)
					: null,
			};
		});
		const witness = l.index.imports.filter((p) =>
			r.review.targets.some((t) => t.exportName === p.exportName && t.importPath === p.importPath),
		);
		return { ...l, witness, hits, impact: "uncertain", reason: "excerpt" };
	});
	return { history, groups, results, downstream, excerpts, sealed: { planned: 4, status: "not_run" } };
}

export function expected(study: Study) {
	return study.samples.map((s) => ({ ...planFor(s), reviewHash: sha(JSON.stringify(reviewFor(study, s))) }));
}
export async function replayExtraction(directory: string) {
	const read = (file: string) => readFileSync(join(directory, file), "utf8");
	const study = await loadStudy();
	assert.deepEqual(expected(study), JSON.parse(read("expected-runs.json")));
	const records = read("attempts.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => {
			const item: unknown = JSON.parse(line);
			assert(responseRecord.check(item), "Invalid response");
			return item;
		});
	const result = scoreStudy(study, records);
	assert.deepEqual(result, JSON.parse(read("pairs.json")), "Extraction archive drift");
	return result;
}

export async function runExtraction(
	directory: string,
	live?: {
		key: string;
		requestForRun: (id: string) => typeof fetch;
		modelId?: ExtractionModel;
		prefix?: ResponseRecord[];
	},
) {
	const study = await loadStudy();
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	const write = (file: string, data: unknown) =>
		writeFileSync(join(directory, file), `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
	write("expected-runs.json", expected(study));
	const responses: ResponseRecord[] = [];
	for (const [index, sample] of study.samples.entries()) {
		const row: ResponseRecord =
			live?.prefix?.[index] ??
			(live
				? await requestExtraction(sample, live.key, live.requestForRun(sample.id), "original", live.modelId)
				: {
						id: sample.id,
						status: "not_run",
						reason: "offline",
						usage: null,
						candidate: null,
						httpStatus: null,
						durationMs: null,
					});
		assert.equal(row.id, sample.id);
		responses.push(row);
		appendFileSync(join(directory, "attempts.jsonl"), `${JSON.stringify(row)}\n`, { flush: true });
	}
	write("pairs.json", scoreStudy(study, responses));
	return replayExtraction(directory);
}
if (import.meta.main) {
	const [mode, dir, ...other] = process.argv.slice(2);
	assert(dir && !other.length && (mode === "--out" || mode === "--dir"), "Use --out <new> or --dir <archive>");
	console.log(JSON.stringify((await (mode === "--out" ? runExtraction(dir) : replayExtraction(dir))).groups));
}
