// The extraction grader is intentionally stricter than the old release-position hit count.
import assert from "node:assert/strict";
import { test } from "node:test";
import { effects, rawClaim, reviewFor, ruleClaim, scoreClaims } from "../scripts/evaluation/claims.ts";
import { quoteField, type ResponseRecord, withoutQuotePattern } from "../scripts/evaluation/extract-request.ts";
import { extract, scoreStudy } from "../scripts/evaluation/extraction.ts";
import { loadStudy } from "../scripts/evaluation/inputs.ts";
import { parseCandidate, requireCandidate } from "../src/agent/verification.ts";

const study = await loadStudy();
const [sample, symbol] = study.samples;
const review = reviewFor(study, sample);
const empty: ResponseRecord = {
	id: sample.id,
	status: "completed",
	reason: null,
	usage: null,
	httpStatus: 200,
	durationMs: 0,
	candidate: { reviewed: ["r1"], changes: [], locations: [] },
};
const positive = ruleClaim(extract(sample, empty).A[0]);
test("the diagnostic drops only the wire quote pattern and never mutates the host's schema", () => {
	const original = requireCandidate({ model: "frozen" });
	const observed = withoutQuotePattern({ model: "frozen" });
	const modified = quoteField(observed.response_format.json_schema.schema);
	assert.equal(modified.pattern, undefined);
	assert.equal(quoteField(original.response_format.json_schema.schema).pattern, "\\S");
	modified.pattern = "\\S";
	assert.deepEqual(observed, original);
});
test("wrong path or level, action, source, name or quote all incur FP and FN", () => {
	for (const patch of [
		{ importPath: "example-sdk" },
		{ releaseId: 42 },
		{ ref: "r2" },
		{ changeType: "breaking" as const },
		{ exportName: "alias" },
		{ quote: "removed" },
		{ source: { line: 1, column: 2 } },
		{ importPath: null, evidenceLevel: "symbol_only" as const },
	]) {
		const m = scoreClaims(sample, review, [{ ...positive, ...patch }]);
		assert.deepEqual([m.tp, m.fp, m.fn], [0, 1, 1]);
	}
});
test("one-to-one attribution is order-independent with a wrong prediction and two correct duplicates", () => {
	const bad = { ...positive, exportName: "bad" };
	for (const claims of [
		[bad, positive, positive],
		[positive, bad, positive],
	]) {
		const score = scoreClaims(sample, review, claims);
		assert.deepEqual([score.tp, score.fp, score.fn], [1, 2, 0]);
		assert.equal(score.marks.filter((m) => m.reason === "duplicate").length, 1);
	}
});
test("repeated ambiguous quotes and pending annotations are not invented negatives", () => {
	const repeated = structuredClone(sample);
	repeated.evidence.releases[0].release.rawBody = `${positive.quote}\n${positive.quote}`;
	const { source: _, ...raw } = positive;
	assert.equal(scoreClaims(repeated, review, [raw]).unscored, 1);
	const pending = { ...review, pending: review.targets };
	assert.equal(scoreClaims(sample, pending, [positive]).marks[0].reason, "pending");
});
test("empty is valid, truncation is not. Zero denominator is null, missing rows cannot silently disappear", () => {
	assert.equal(parseCandidate('{"reviewed":[').kind, "invalid");
	const cases = study.samples.map((s) => ({ ...empty, id: s.id }));
	const result = scoreStudy(study, cases);
	assert.equal(result.results[0].B?.precision, null);
	assert.equal(result.results[0].B?.fn, 1);
	assert.equal(result.results[3].B?.recall, null);
	assert.equal(result.results[3].B?.f1, null);
	assert.throws(() => scoreStudy(study, cases.slice(1)));
	const failed = scoreStudy(study, [
		{ ...empty, status: "failed", reason: "output_truncated", candidate: null },
		...cases.slice(1),
	]);
	assert.equal(failed.results[0].B, null);
	assert.equal(failed.results[0].C, null);
	assert.equal(failed.groups[0].arms[1].fullRecall, 0);
	assert.equal(failed.downstream[2].observations.D02, "failed");
	assert.equal(failed.history[0].B, null);
});
test("C downgrades an unsupported path and never takes credit for a separately discovered symbol", () => {
	const proposal = {
		releaseId: 110,
		evidenceRef: "r1",
		changeType: "removal" as const,
		exportName: "parse",
		importPath: "example-sdk",
		evidenceSnippet: "Removed `parse`.",
	};
	const withClaim = extract(symbol, {
		...empty,
		id: symbol.id,
		candidate: { reviewed: ["r1"], locations: [], changes: [proposal] },
	});
	assert.equal(withClaim.C?.[0].evidenceLevel, "symbol_only");
	assert.deepEqual(withClaim.upstreamIssues, ["unsupported_import_path"]);
	assert.equal(withClaim.B?.[0].importPath, "example-sdk");
	const omitted = extract(symbol, { ...empty, id: symbol.id });
	assert.deepEqual(omitted.C, []);
	assert.equal(omitted.independent?.length, 1);
	const score = (p: ReturnType<typeof rawClaim>[]) => scoreClaims(symbol, reviewFor(study, symbol), p);
	const b = [rawClaim(proposal)],
		c = withClaim.C?.map(ruleClaim) ?? [];
	const comparison = effects(score(c), score(b), score(c), b, c);
	assert.equal(comparison.wrongRemoved, 1);
	assert.equal(comparison.falseRejectionRate, null);
});
test("separate export names on the same source line have independent scores", () => {
	const rest = study.samples.find((s) => s.id === "rest-hooks");
	assert(rest);
	const truth = reviewFor(study, rest);
	const quote = rest.evidence.releases[0].release.rawBody?.split("\n")[14].trim().slice(2);
	assert(quote);
	const output = truth.targets.map((t) => ({ ...t, quote }));
	assert.equal(scoreClaims(rest, truth, output).tp, 11);
	assert.equal(scoreClaims(rest, truth, output.slice(1)).fn, 1);
});
test("real named import is a component witness only, namespace import never certifies absence", () => {
	const result = scoreStudy(
		study,
		study.samples.map((s) => ({ ...empty, id: s.id })),
	);
	assert.partialDeepStrictEqual(result.excerpts[0].witness[0], {
		file: "src/graph/index.ts",
		line: 3,
		column: 3,
		exportName: "defaultExchanges",
	});
	assert.equal(result.excerpts[1].impact, "uncertain");
	assert.equal(result.downstream[0].overall.plan.upgrades, 9);
	assert.equal(result.results[3].review.targets.length, 0);
});
