// Join the owner's upstream review only after obtaining the rule, raw and verified outputs.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { arr, compile, int, lit, nullable, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { type Candidate, candidateSchema, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";
import { baselineVersion, type Change, changeSchema, extractChanges, extractorVersion } from "../src/extraction.ts";
import { freezeSample, scope, snapshotHash } from "./compare-extraction.ts";
import { simulatedCandidate } from "./quality-candidate.ts";

const directory = new URL("../experiments/quality/", import.meta.url);
const positive = int({ minimum: 1 });
const reviewFile = compile(
	obj({
		version: lit("upstream-1"),
		source: lit("../releases/review.md"),
		snapshotHash: str(),
		releaseIds: arr(positive, { uniqueItems: true }),
		items: arr(
			obj({
				releaseId: positive,
				line: positive,
				column: positive,
				reviewLine: positive,
				decision: oneOf(["include", "exclude", "pending"]),
				reason: str({ minLength: 1 }),
				evidenceLevel: opt(oneOf(["symbol_only", "insufficient"])),
				exportName: opt(str({ minLength: 1 })),
			}),
		),
	}),
);
const classified = arr(changeSchema);
const historyFile = compile(
	arr(
		obj(
			{
				provider: str(),
				modelId: str(),
				promptVersion: str(),
				status: oneOf(["failed", "completed"]),
				httpStatus: opt(positive),
				reason: opt(str()),
				attempts: lit(1),
				sample: obj({
					packageName: str(),
					repository: str(),
					installedVersion: str(),
					targetVersion: str(),
					snapshotHash: str(),
					releases: arr(obj({ ref: str(), version: str(), releaseId: positive, snapshotRef: str() })),
				}),
				A: obj(
					{ extractorVersion: oneOf([baselineVersion, extractorVersion]), changes: classified },
					{ open: true },
				),
				B: nullable(candidateSchema),
				C: nullable(obj({ changes: classified, issues: arr(str()) }, { open: true })),
			},
			{ open: true },
		),
		{ minItems: 1 },
	),
);

export async function loadInputs() {
	const evidence = { ...scope, releases: await freezeSample(), queries: [] };
	const review: unknown = JSON.parse(await readFile(new URL("review-v1.json", directory), "utf8"));
	const runs: unknown = JSON.parse(await readFile(new URL("../agent/comparison.json", directory), "utf8"));
	assert(reviewFile.check(review), "Invalid upstream review");
	assert(historyFile.check(runs), "Invalid archived comparison");
	return { evidence, review, runs };
}
type Inputs = Awaited<ReturnType<typeof loadInputs>>;
type Run = Inputs["runs"][number];
type Output = { kind: "raw"; changes: Candidate["changes"] } | { kind: "classified"; changes: Change[] };
type Position = { releaseId: number; line: number; column: number };
type Claim = {
	releaseId: number;
	evidenceSnippet: string;
	changeType: string;
	exportName: string | null;
	importPath: string | null;
	evidenceLevel: Change["evidenceLevel"];
	sourceLocation?: Change["sourceLocation"];
	evidenceRef?: string;
};

function validate({ evidence, review, runs }: Inputs) {
	const sources = evidence.releases;
	assert.equal(review.snapshotHash, snapshotHash);
	assert.deepEqual(
		review.releaseIds,
		sources.map((r) => r.release.releaseId),
	);
	for (const { sample, B, C, status } of runs) {
		assert.equal(sample.snapshotHash, snapshotHash);
		assert.equal(sample.packageName, scope.packageName);
		assert.equal(sample.repository, scope.repository);
		assert.equal(sample.installedVersion, scope.installedVersion);
		assert.equal(sample.targetVersion, scope.targetVersion);
		assert.deepEqual(
			sample.releases,
			sources.map(({ ref, version, snapshotRef, release }) => ({
				ref,
				version,
				snapshotRef,
				releaseId: release.releaseId,
			})),
		);
		assert.equal(status === "completed", B !== null);
		assert.equal(B === null, C === null);
	}
	const seen: Position[] = [];
	for (const item of review.items) {
		const text = sentence(evidence, item);
		assert(
			text && text.trim() === text && !seen.some((p) => samePosition(p, item)),
			"Invalid or repeated review location",
		);
		seen.push(item);
		assert.equal(item.decision === "include", item.evidenceLevel !== undefined);
		assert.equal(item.evidenceLevel === "symbol_only", item.exportName !== undefined);
		if (item.exportName) assert(text.includes(item.exportName));
	}
}
function samePosition(a: Position, b: Position) {
	return a.releaseId === b.releaseId && a.line === b.line && a.column === b.column;
}
function sentence(evidence: Inputs["evidence"], p: Position) {
	const line = evidence.releases.find((r) => r.release.releaseId === p.releaseId)?.release.rawBody?.split(/\r\n?|\n/)[
		p.line - 1
	];
	if (!line || !/^\s*[-*+]\s+$/.test(line.slice(0, p.column - 1))) return;
	return line.slice(p.column - 1);
}

function claims(output: Output): Claim[] {
	if (output.kind === "raw")
		return output.changes.map((c) => ({
			...c,
			evidenceLevel:
				c.importPath !== null ? "path_verified" : c.exportName !== null ? "symbol_only" : "insufficient",
		}));
	return output.changes.map((c) => ({
		...c,
		exportName: c.evidenceLevel === "insufficient" ? null : c.exportName,
		importPath: c.evidenceLevel === "path_verified" ? c.importPath : null,
	}));
}

// This cohort has exactly one change per bullet. Never award a hit for a selected substring.
function locate(evidence: Inputs["evidence"], claim: Claim): Position | "ambiguous" | "unlocated" {
	const { releaseId, evidenceRef, evidenceSnippet, sourceLocation } = claim;
	const source = evidence.releases.find((r) => r.release.releaseId === releaseId);
	const body = source?.release.rawBody;
	if (!body || (evidenceRef && evidenceRef !== source.ref)) return "unlocated";
	const quote = evidenceSnippet.trim().replace(/^[-*+]\s+/, "");
	if (!quote) return "unlocated";
	let position: Position;
	if (sourceLocation) {
		position = { releaseId, line: sourceLocation.line, column: sourceLocation.column };
	} else {
		const start = body.indexOf(quote);
		if (start < 0) return "unlocated";
		if (body.indexOf(quote, start + 1) >= 0) return "ambiguous";
		const prefix = body.slice(0, start).split(/\r\n?|\n/);
		position = { releaseId, line: prefix.length, column: prefix[prefix.length - 1].length + 1 };
	}
	return sentence(evidence, position) === quote ? position : "unlocated";
}

export function score({ review, evidence }: Inputs, output: Output) {
	const actual = claims(output);
	const located: { position: Position; claim: Claim }[] = [];
	const exceptions: {
		reason: "duplicate" | "pending" | "unreviewed" | "unlocated" | "ambiguous";
		claim: Claim;
		position?: Position;
	}[] = [];
	const positions: Position[] = review.items
		.filter((x) => x.decision === "include")
		.map(({ releaseId, line, column }) => ({ releaseId, line, column }));
	for (const claim of actual) {
		const p = locate(evidence, claim);
		if (typeof p === "string") {
			exceptions.push({ reason: p, claim });
			continue;
		}
		if (located.some((x) => samePosition(x.position, p))) {
			exceptions.push({ reason: "duplicate", claim, position: p });
			continue;
		}
		located.push({ position: p, claim });
		const label = review.items.find((x) => samePosition(x, p));
		if (!label || label.decision === "pending")
			exceptions.push({ reason: label ? "pending" : "unreviewed", claim, position: p });
		else if (label.decision === "exclude") positions.push(p);
	}
	const rows = positions.map((p) => {
		const expected = review.items.find((x) => samePosition(x, p)) ?? null;
		const actual = located.find((x) => samePosition(x.position, p))?.claim ?? null;
		const difference = !actual
			? "missed"
			: expected?.decision !== "include"
				? "extra"
				: expected.evidenceLevel !== actual.evidenceLevel
					? "wrong_level"
					: (expected.exportName ?? null) !== actual.exportName
						? "wrong_symbol"
						: "match";
		return { ...p, evidence: sentence(evidence, p), expected, actual, difference };
	});
	const releases = evidence.releases.map(({ ref, release }) => ({
		ref,
		releaseId: release.releaseId,
		output: actual.filter((c) => c.releaseId === release.releaseId).length,
	}));
	const count = (reason: string) => exceptions.filter((e) => e.reason === reason).length;
	const missed = rows.filter((r) => r.difference === "missed").length;
	const extra = rows.filter((r) => r.difference === "extra").length;
	const summary = {
		output: actual.length,
		hits: rows.length - extra - missed,
		missed,
		extra,
		wrongLevel: rows.filter((r) => r.difference === "wrong_level").length,
		wrongSymbol: rows.filter((r) => r.difference === "wrong_symbol").length,
		falsePath: rows.filter((r) => r.actual?.evidenceLevel === "path_verified" && r.difference !== "match").length,
		emptyReleases: releases.filter((r) => r.output === 0).length,
		duplicate: count("duplicate"),
		pending: count("pending"),
		unreviewed: count("unreviewed"),
		ambiguous: count("ambiguous"),
		unlocated: count("unlocated"),
	};
	return { summary, releases, rows, exceptions };
}

function measure(data: Inputs, run: Run) {
	const { provider, modelId, promptVersion, status, httpStatus, reason, A, B, C } = run;
	const checked = B ? verifyCandidate(B, { ...data.evidence, extractorVersion: A.extractorVersion }) : null;
	// An archived C must be reproducible from this response, with that run's rule version.
	if (C) {
		assert.deepEqual(C.changes, checked?.changes);
		assert.deepEqual(C.issues, checked?.issues);
	}
	return {
		provider,
		modelId,
		promptVersion,
		status,
		reason,
		httpStatus,
		requestSucceeded: httpStatus !== undefined && httpStatus >= 200 && httpStatus < 300,
		structureValid: !!B,
		coverage: checked?.coverage ?? null,
		extractorVersion: A.extractorVersion,
		rules: score(data, { kind: "classified", changes: A.changes }),
		raw: B ? score(data, { kind: "raw", changes: B.changes }) : null,
		checked: checked ? score(data, { kind: "classified", changes: checked.changes }) : null,
		issues: checked?.issues ?? null,
	};
}

export function replayQuality(data: Inputs) {
	validate(data);
	const { evidence, review, runs } = data;
	const changes = evidence.releases.flatMap((r) => extractChanges(r.release, scope.packageName));
	const levels = { insufficient: 0, symbol_only: 0, path_verified: 0 };
	for (const item of review.items) if (item.evidenceLevel) levels[item.evidenceLevel]++;
	const candidate = simulatedCandidate(evidence);
	return {
		snapshotHash,
		releases: runs[0].sample.releases,
		review: {
			version: review.version,
			source: review.source,
			levels,
			pending: review.items.filter((x) => x.decision === "pending"),
			excluded: review.items.filter((x) => x.decision === "exclude"),
		},
		history: runs.map((run) => measure(data, run)),
		replay: runs.map((run) => measure(data, { ...run, A: { extractorVersion, changes }, C: null })),
		simulation: {
			modelRequests: 0,
			reviewed: candidate.reviewed,
			raw: score(data, { kind: "raw", changes: candidate.changes }),
			verification: ([baselineVersion, extractorVersion] as const).map((version) => {
				const checked = verifyCandidate(candidate, { ...evidence, extractorVersion: version });
				return {
					version,
					issues: checked.issues,
					impact: assessImpact(checked.changes, checked.usage),
					checked: score(data, { kind: "classified", changes: checked.changes }),
				};
			}),
		},
	};
}

if (import.meta.main) {
	const result = replayQuality(await loadInputs());
	await writeFile(new URL("results.json", directory), `${JSON.stringify(result, null, 2)}\n`);
	console.table(
		result.simulation.verification.map((row) => ({
			simulation: row.version,
			accepted: row.checked.summary.output,
			impact: row.impact.kind,
		})),
	);
	for (const stage of ["history", "replay"] as const)
		for (const row of result[stage]) {
			console.log(stage, row.promptVersion, row.status, row.reason ?? "", row.coverage);
			console.table({
				[row.extractorVersion]: row.rules.summary,
				raw: row.raw?.summary ?? null,
				checked: row.checked?.summary ?? null,
			});
		}
}
