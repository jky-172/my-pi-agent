// Post-hoc verifier comparison on stored Flash responses. No model, transport or new samples.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { VerificationVersion } from "../../src/agent/verification.ts";
import { classification } from "./claims.ts";
import type { ResponseRecord } from "./extract-request.ts";
import { responseRecord, scoreStudy } from "./extraction.ts";
import { replayFlashDiagnostic } from "./flash-diagnostic.ts";
import { loadStudy, type Study, sha } from "./inputs.ts";

type Result = ReturnType<typeof scoreStudy>["results"][number];
type Row = ReturnType<typeof countRow>;

export async function replayFlashHost(root: string) {
	// This also replays extraction. Both historical versions must reproduce the original files first.
	await replayFlashDiagnostic(join(root, "diagnostic"));
	const study = await loadStudy();
	const primary = readAttempts(join(root, "extraction"));
	const diagnostic = readAttempts(join(root, "diagnostic"));
	const probe = diagnostic.rows.map(({ response }) => response);
	const records = study.samples.map(({ id }): ResponseRecord => {
		if (id === "execa")
			return {
				id,
				status: "not_run",
				reason: "outside_probe",
				usage: null,
				httpStatus: null,
				durationMs: null,
				candidate: null,
			};
		const record = probe.find((r) => r.id === id);
		assert(record);
		return record;
	});
	return {
		mode: "posthoc",
		modelRequests: 0,
		attemptsSha256: { extraction: primary.digest, diagnostic: diagnostic.digest },
		diagnostic: compare(study, records),
		baseline: compare(
			study,
			primary.rows.filter((r) => r.variant === "baseline").map((r) => r.response),
		),
		optimized: compare(
			study,
			primary.rows.filter((r) => r.variant === "optimized").map((r) => r.response),
		),
	};
}

function readAttempts(directory: string) {
	const log = readFileSync(join(directory, "attempts.jsonl"), "utf8");
	const rows = log
		.trimEnd()
		.split("\n")
		.map((line) => {
			const {
				variant,
				inputSha256: _input,
				bodySha256: _body,
				...response
			}: Record<string, unknown> = JSON.parse(line);
			assert(variant === "baseline" || variant === "optimized");
			assert(responseRecord.check(response) && response.status !== "not_run");
			return { variant, response };
		});
	return { digest: sha(log), rows };
}

function compare(study: Study, records: ResponseRecord[]) {
	const versions: VerificationVersion[] = ["clauses-1", "clauses-2", "clauses-3"];
	return versions.map((version) => {
		const { results, excerpts, sealed } = scoreStudy(study, records, version);
		const rows = results.filter((r) => r.status !== "not_run").map(countRow);
		const groups = [...new Set(rows.map((r) => r.cohort))].map((name) => ({
			name,
			...total(rows.filter((r) => r.cohort === name)),
		}));
		// These are AST import witnesses in excerpts. The source coverage cannot establish project impact.
		const locations = excerpts.map(({ id, taskId, witness, hits, impact, reason }) => {
			function match(arm: "B" | "C") {
				const sites = hits.find((h) => h.arm === arm)?.locations;
				return (
					sites && {
						hits: sites.filter((site) => witness.includes(site)).length,
						sites: sites.map(({ file, line, column, importPath, exportName, localName }) => ({
							file,
							line,
							column,
							importPath,
							exportName,
							localName,
						})),
					}
				);
			}
			return { id, taskId, impact, reason, witnesses: witness.length, raw: match("B"), checked: match("C") };
		});
		return { version, ...total(rows), groups, rows, locations, sealed };
	});
}

function countRow({ id, cohort, status, review, B, C, effects }: Result) {
	const targets = review.targets.length;
	// Failed parses retain every planned target in the recall denominator and have no raw hits to lose.
	function counts(score: Result["B"]) {
		const { tp, fp, fn, unscored } = score ?? { tp: 0, fp: 0, fn: targets, unscored: 0 };
		return { tp, fp, fn, unscored };
	}
	return {
		id,
		cohort,
		status,
		targets,
		raw: counts(B),
		checked: counts(C),
		hits: B?.tp ?? 0,
		lost: effects?.lost.length ?? 0,
	};
}

function total(rows: Row[]) {
	const sum = (get: (r: Row) => number) => rows.reduce((n, row) => n + get(row), 0);
	const hits = sum((r) => r.hits);
	const lost = sum((r) => r.lost);
	function metrics(arm: "raw" | "checked") {
		return {
			...classification(
				sum((r) => r[arm].tp),
				sum((r) => r[arm].fp),
				sum((r) => r[arm].fn),
			),
			unscored: sum((r) => r[arm].unscored),
		};
	}
	return {
		inputs: rows.length,
		parsed: rows.filter((r) => r.status === "completed").length,
		targets: sum((r) => r.targets),
		raw: metrics("raw"),
		checked: metrics("checked"),
		hits,
		lost,
		falseRejectionRate: hits ? lost / hits : null,
	};
}
