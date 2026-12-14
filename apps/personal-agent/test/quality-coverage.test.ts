// Exercise the one-shot Pi comparison with scripted responses, never derive replies from rule outputs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { contentText, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { compareExtraction, freezeSample } from "../scripts/compare-extraction.ts";
import { excerpts } from "../src/agent/context.ts";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { type Candidate, verifyCandidate } from "../src/agent/verification.ts";
import { assessImpact } from "../src/analysis/impact.ts";

const all = ["r1", "r2", "r3", "r4", "r5"];
const sample = await freezeSample();

test("a prompt must name the complete checklist without offering a one-ref empty answer to copy", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-checklist-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let prompt = "";
	const run = await compareExtraction(dir, settings("faux", "prepared", {}), {
		resolveModel: () =>
			scriptedModel([
				({ messages }) => {
					prompt = messages
						.filter((m) => m.role === "system")
						.map((m) => contentText(m.content))
						.join("");
					return fauxAssistantMessage('{"reviewed":["r1"],"changes":[],"locations":[]}');
				},
			]),
	});
	assert.doesNotMatch(prompt, /"reviewed":\["r1"\]/);
	assert.match(prompt, /r1、r2、r3、r4、r5/);
	assert.equal(run.promptVersion, "execa-3");
	assert.deepEqual(run.B?.reviewed, ["r1"]);
});

test("bounded formal context fits the actual five notes, overflow stays explicit", () => {
	const notes = excerpts(sample, "upgrade-4");
	assert.deepEqual(
		notes.releases.filter((r) => r.truncated).map((r) => r.ref),
		[],
	);
	assert.deepEqual(
		notes.releases.map((r) => r.untrustedText),
		sample.map((r) => r.release.rawBody),
	);
	const legacy = excerpts(sample, "upgrade-3");
	assert.deepEqual(
		legacy.releases.filter((r) => r.truncated).map((r) => r.ref),
		["r2", "r4"],
	);
	const many = Array.from({ length: 9 }, (_, i) => ({
		...sample[0],
		ref: `r${i + 1}`,
		release: { ...sample[0].release, rawBody: "a".repeat(9000) },
	}));
	const cut = excerpts(many, "upgrade-4");
	assert.equal(cut.truncated, true);
	assert.equal(cut.omitted, 1);
	assert(cut.releases.reduce((n, r) => n + r.untrustedText.length, 0) <= 8192);
});

for (const [scenario, reviewed, expected] of [
	["one", ["r1"], "uncovered"],
	["duplicate", [...all, "r1"], "uncovered"],
	["unknown", [...all, "r9"], "uncovered"],
	["omission", all, "omitted"],
	["truncated", all, "failed"],
	["valid", all, "omitted"],
] as const) {
	test(`Faux comparison: ${scenario} consumes one request and retains the actual declaration`, async (t) => {
		const dir = mkdtempSync(join(tmpdir(), "pa-coverage-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const candidate: Candidate = { reviewed: [...reviewed], changes: [], locations: [] };
		if (scenario === "valid") {
			const r = sample[1];
			const quote = r.release.rawBody?.split("\r\n")[4].slice(2);
			assert(quote);
			candidate.changes.push({
				evidenceRef: r.ref,
				releaseId: r.release.releaseId,
				changeType: "behavior",
				evidenceSnippet: quote,
				exportName: null,
				importPath: null,
			});
		}
		let requests = 0;
		const run = await compareExtraction(dir, settings("faux", "prepared", {}), {
			resolveModel: () =>
				scriptedModel([
					(_, opts) => {
						requests++;
						assert.equal(opts?.maxRetries, 0);
						assert.equal(opts?.maxTokens, 2048);
						return fauxAssistantMessage(JSON.stringify(candidate), {
							stopReason: scenario === "truncated" ? "length" : "stop",
						});
					},
				]),
		});
		assert.equal(requests, 1);
		assert.equal(run.attempts, 1);
		if (expected === "failed") {
			assert.equal(run.status, "failed");
			assert.equal(run.reason, "output_truncated");
			assert.equal(run.B, null);
			assert.equal(run.C, null);
			return;
		}
		assert.equal(run.status, "completed");
		assert.deepEqual(run.B, candidate);
		assert.equal(run.C?.coverage.outcome, expected);
		assert.deepEqual(run.C.coverage.missing, scenario === "one" ? all.slice(1) : []);
		assert.deepEqual(run.C.coverage.duplicate, scenario === "duplicate" ? ["r1"] : []);
		assert.deepEqual(run.C.coverage.unknown, scenario === "unknown" ? ["r9"] : []);
		assert.deepEqual(run.C.coverage.omitted, ["r2", "r4"]);
		assert.equal(run.C.changes.length, scenario === "valid" ? 1 : 0);
	});
}

test("a scripted complete response covers every recognized clause without importing review or rule output", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "pa-complete-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const changes: Candidate["changes"] = [];
	for (const [index, lines] of [
		[1, [5, 6, 7, 16]],
		[3, [5, 6, 7, 8, 9, 10, 11]],
	] as const) {
		const { ref, release } = sample[index];
		for (const line of lines) {
			const quote = release.rawBody?.split("\r\n")[line - 1].slice(2);
			assert(quote);
			changes.push({
				releaseId: release.releaseId,
				evidenceRef: ref,
				evidenceSnippet: quote,
				changeType: "behavior",
				exportName: ref === "r2" && line === 7 ? "$" : line === 16 ? "execaNode" : null,
				importPath: null,
			});
		}
	}
	const response = { reviewed: all, changes, locations: [] };
	const row = await compareExtraction(dir, settings("faux", "prepared", {}), {
		resolveModel: () => scriptedModel([fauxAssistantMessage(JSON.stringify(response))]),
	});
	assert.deepEqual(row.B, response);
	assert.equal(row.C?.changes.length, 11);
	assert.deepEqual(row.C.issues, ["missing_usage_query", "missing_usage_query"]);
	assert.equal(row.C.coverage.outcome, "candidates");
	assert.equal(row.attempts, 1);
});

test("all-reviewed empty text is distinct from omissions and never proves safety", () => {
	const evidence = {
		packageName: "execa",
		installedVersion: "10.0.0",
		targetVersion: "10.2.1",
		repository: sample[0].release.repository,
		releases: [sample[0]],
		queries: [],
	};
	const empty = verifyCandidate({ reviewed: ["r1"], changes: [], locations: [] }, evidence);
	assert.deepEqual(empty.issues, []);
	assert.equal(empty.coverage.outcome, "empty");
	assert.equal(assessImpact(empty.changes, empty.usage).kind, "uncertain");
});
