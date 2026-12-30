// Offline contract tests for the single upstream request. No provider, worker, or answer files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { notes } from "../scripts/npm-p0/week3/cases.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { proposalRequest, proposalResult } from "../scripts/npm-p0/week3-live/proposal.ts";
import { analysisPrompt } from "../src/agent/context.ts";
import { numberedRelease, requireBatchLines } from "../src/agent/line-evidence.ts";

const cases = staticBatch("verify");
const [js, go, checkout, , node] = cases;

test("one original whole-release window per case, without downstream material", () => {
	const counts = [
		[0, 0],
		[6, 1],
		[8, 60],
		[5, 0],
		[7, 0],
		[1, 0],
	];
	for (const [i, c] of cases.entries()) {
		const [shown, omitted] = counts[i];
		const response = proposalResult(c, null);
		const request = proposalRequest(c);
		const refs = Array.from({ length: shown }, (_, n) => `r${n + 1}`);
		assert.deepEqual(response.refs, refs);
		assert.equal(response.omitted, omitted);
		if (!shown) {
			assert.equal(request, null);
			assert.equal(response.reason, "no_release_evidence");
			continue;
		}
		assert(request);
		assert.equal(response.reason, "missing_response");
		assert.equal(request.system, analysisPrompt("upgrade-5", "lines", "clauses-9"));
		assert.deepEqual(request.schema, requireBatchLines({}, refs).response_format);
		assert(Buffer.byteLength(JSON.stringify(request)) < 30000);
		const { packageName, from, to } = c.info;
		assert.deepEqual(JSON.parse(request.prompt.slice(request.prompt.indexOf("\n") + 1)), {
			packageName,
			targetVersion: to,
			installedVersion: from,
			coverage: "incomplete",
			reviewable: refs,
			releases: notes(c.task)
				.slice(0, shown)
				.map((r, j) =>
					numberedRelease({
						ref: refs[j],
						version: r.version,
						releaseId: r.id,
						untrustedText: r.body,
					}),
				),
			omitted,
			queries: 0,
		});
	}
});

test("reject malformed responses and citations outside the actual review window", () => {
	const claim = { evidenceRef: "r1", line: 99999, changeType: "behavior", exportName: null, importPath: null };
	const inputs = [
		["{", "invalid_json"],
		[" ".repeat(32769), "output_too_long"],
		[JSON.stringify({ reviewed: [], changes: [], locations: [] }), "invalid_schema"],
		[JSON.stringify({ reviewed: ["r7"], changes: [] }), "invalid_release_review"],
		[JSON.stringify({ reviewed: [], changes: [claim] }), "unreviewed_release"],
		[JSON.stringify({ reviewed: ["r1"], changes: [claim] }), "invalid_evidence_line"],
	];
	for (const [text, reason] of inputs) {
		const response = proposalResult(go, text);
		assert.equal(response.reason, reason);
		assert.equal(response.checked, null);
		assert.deepEqual(response.sites, []);
	}
	assert.equal(proposalResult(js, '{"reviewed":[],"changes":[]}').checked, null);
	assert.throws(() => proposalRequest({ ...go, evidence: { ...go.evidence, releases: "tampered" } }), /release_scope/);
});

test("keep unreviewed releases and rejected semantic proposals out of model hits", () => {
	const { refs } = proposalResult(go, null);
	const result = proposalResult(go, JSON.stringify({ reviewed: refs, changes: [] }));
	assert(result.checked);
	assert.deepEqual(result.checked.result.coverage.missing, ["r7"]);
	assert.deepEqual(result.sites, []);
	const unsupported = proposalResult(
		node,
		JSON.stringify({
			reviewed: ["r1"],
			changes: [{ evidenceRef: "r1", line: 6, changeType: "removal", exportName: "v4", importPath: "uuid" }],
		}),
	);
	assert(unsupported.checked?.result.issues.includes("unverified_change"));
	assert.deepEqual(unsupported.sites, []);
});

test("R preserves B configuration and ignores mentions from omitted releases", () => {
	const config = checkout.rows.find((r) => r.group === "B")?.sites.filter((s) => s.kind === "config");
	assert(config?.length);
	assert.deepEqual(
		proposalResult(checkout, null).ruleSites.filter((s) => s.kind === "config"),
		config,
	);
	const baseline = go.rows.find((r) => r.group === "B");
	const selected = go.details.ranked.at(-1);
	assert(baseline && selected && go.details.ranked.length > 1);
	const ranked = (release: number) =>
		proposalResult(
			{
				...go,
				details: { ...go.details, mentions: [{ release, line: 1, ids: [selected.id] }] },
			},
			null,
		).ruleSites;
	const registry = notes(go.task);
	assert.deepEqual(ranked(registry[6].id), baseline.sites);
	assert.deepEqual(ranked(registry[0].id)[0], baseline.sites.at(-1));
});
