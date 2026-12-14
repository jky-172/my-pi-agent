// Observe the actual Agent Core transcript, not just the number of releases in the task journal.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { arr, bool, compile, int, obj, str } from "@earendil-works/pi-schema";
import { freezeSample, scope } from "../scripts/compare-extraction.ts";
import { scriptedModel, settings } from "../src/agent/model.ts";
import type { Candidate } from "../src/agent/verification.ts";
import { freezeGithubInput } from "../src/analysis/snapshots.ts";
import { withAgent } from "../src/runtime/startup.ts";

const packet = compile(
	obj(
		{
			releases: arr(obj({ ref: str(), releaseId: int(), untrustedText: str(), truncated: bool() }, { open: true })),
		},
		{ open: true },
	),
);
const all = ["r1", "r2", "r3", "r4", "r5"];
const empty: Candidate = { reviewed: all, changes: [], locations: [] };

async function analyze(
	t: TestContext,
	candidate: Candidate,
	options: { stopReason?: "length"; sample?: "target-only"; prompt?: "upgrade-3" } = {},
) {
	const directory = mkdtempSync(join(tmpdir(), "quality-formal-"));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	// This temporary npm project is constructed for the test. Only the upstream text comes from a real repository.
	const root = join(directory, "local");
	mkdirSync(root);
	const { packageName, installedVersion, targetVersion } = scope;
	writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { [packageName]: installedVersion } }));
	writeFileSync(
		join(root, "package-lock.json"),
		JSON.stringify({
			lockfileVersion: 3,
			packages: { [`node_modules/${packageName}`]: { version: installedVersion } },
		}),
	);
	writeFileSync(join(root, "index.ts"), 'import { execaNode as launch } from "execa";');
	const grant = { ownerId: "local", projectId: "local", root, kind: "project" as const };
	const request = {
		ownerId: grant.ownerId,
		projectId: grant.projectId,
		analysisId: "test",
		packageName,
		targetVersion,
	};
	const messagesSeen: string[] = [];
	const text = JSON.stringify(candidate);
	const agent = settings("faux", "prepared", { PA_PROMPT_VERSION: options.prompt });
	const { saved, sources } = await withAgent(
		directory,
		async (host) => {
			const project = freezeGithubInput(directory, request, grant);
			const releases = await freezeSample(directory);
			const sources = options.sample === "target-only" ? releases.slice(0, 1) : releases;
			const { taskId } = await host.submitAnalysis({
				...project,
				agent,
				source: "offline",
				maxPages: 0,
				releaseSnapshotRefs: sources.map((x) => x.snapshotRef),
			});
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			return { saved: await host.lookupAnalysis(request.ownerId, request.analysisId), sources };
		},
		{
			tools: {
				authorize: (s) => s.ownerId === grant.ownerId && s.projectId === grant.projectId && s.source === "offline",
				resolveModel: () =>
					scriptedModel([
						({ messages }, requestOptions) => {
							const user = messages.find((m) => m.role === "user");
							assert(user);
							if (!options.prompt) {
								const system = messages
									.filter((m) => m.role === "system")
									.map((m) => contentText(m.content))
									.join("");
								assert.match(system, /reviewed/);
								assert.doesNotMatch(system, /"reviewed":\["r1"\]/);
							}
							messagesSeen.push(contentText(user.content));
							assert.equal(requestOptions?.maxRetries, 0);
							assert.equal(requestOptions?.maxTokens, 2048);
							return fauxAssistantMessage(text, { stopReason: options.stopReason ?? "stop" });
						},
					]),
			},
		},
	);
	assert(saved?.journal);
	assert.equal(messagesSeen.length, 1);
	assert.equal(saved.journal.attempts.length, 1);
	assert.equal(saved.input.agent?.maxModelAttempts, 4);
	assert.equal(saved.input.agent?.promptVersion, options.prompt ?? "upgrade-4");
	assert.equal(saved.journal.facts.range?.coverage.requests, 0);
	assert.equal(saved.journal.facts.dependency?.installedVersion, installedVersion);
	assert.doesNotMatch(messagesSeen[0], /reviewLine|expectedOutcome|evidenceLevel|independent_symbol_evidence/);
	const data: unknown = JSON.parse(messagesSeen[0].slice(messagesSeen[0].lastIndexOf("\n") + 1));
	assert(packet.check(data));
	// The task orders by ascending semver. Never borrow a comparison ref for the same release.
	const expected = sources.toReversed();
	assert.deepEqual(
		data.releases.map((r) => r.ref),
		all.slice(0, expected.length),
	);
	assert.deepEqual(
		data.releases.map((r) => r.releaseId),
		expected.map((r) => r.release.releaseId),
	);
	return { saved, expected, actual: data.releases, prompt: messagesSeen[0] };
}

test("prepared task includes every public body when the five notes together fit 8192 characters", async (t) => {
	const { saved, expected, actual, prompt } = await analyze(t, empty);
	assert.match(prompt, /r1、r2、r3、r4、r5/);
	const originals = expected.map((r) => r.release.rawBody);
	const lengths = originals.map((x) => x?.length ?? 0);
	assert(lengths.reduce((a, b) => a + b, 0) <= 8192);
	assert.deepEqual(
		actual.map((x) => x.untrustedText.length),
		lengths,
	);
	assert.deepEqual(
		actual.map((x) => x.untrustedText),
		originals,
	);
	assert(actual.every((x) => !x.truncated));
	assert.equal(saved.journal?.attempts[0].injected.truncated, false);
	assert(saved.report?.analysis);
	assert(!saved.report.analysis.issues.includes("release_context_truncated"));
});

test("the frozen older prompt keeps its clipping and cannot report coverage for the clipped text", async (t) => {
	const { saved, actual } = await analyze(t, empty, { prompt: "upgrade-3" });
	assert.deepEqual(
		actual.filter((r) => r.truncated).map((r) => r.ref),
		["r2", "r4"],
	);
	assert.equal(saved.journal?.attempts[0].injected.truncated, true);
	assert.equal(saved.report?.analysis?.candidateCoverage?.outcome, "uncovered");
	assert(saved.report.analysis.issues.includes("release_context_truncated"));
	assert.equal(saved.report.impact.kind, "uncertain");
});

for (const [label, reviewed, issue] of [
	["only r1", ["r1"], "missing_release_review"],
	["duplicate", [...all, "r1"], "duplicate_review"],
	["unknown", [...all, "r6"], "unknown_release_ref"],
	["all reviewed but empty", all, "omitted_change"],
] as const) {
	test(`formal task: ${label} cannot turn an empty model response into a negative finding`, async (t) => {
		const { saved } = await analyze(t, { ...empty, reviewed: [...reviewed] });
		assert.equal(saved.state.outcome?.status, "completed");
		assert.equal(saved.report?.impact.kind, "uncertain");
		assert(saved.report.analysis);
		assert(saved.report.analysis.issues.includes(issue));
		const coverage = saved.report.analysis.candidateCoverage;
		assert(coverage);
		assert.deepEqual(coverage, saved.journal?.coverage);
		assert.deepEqual(coverage.reviewed, label === "only r1" ? ["r1"] : all);
		assert.deepEqual(coverage.missing, label === "only r1" ? all.slice(1) : []);
		assert.deepEqual(coverage.duplicate, label === "duplicate" ? ["r1"] : []);
		assert.deepEqual(coverage.unknown, label === "unknown" ? ["r6"] : []);
		assert.deepEqual(coverage.omitted, ["r2", "r4"]);
		assert.equal(coverage.outcome, issue === "omitted_change" ? "omitted" : "uncovered");
		assert.equal(saved.report.analysis.changeSource, "independent_symbols");
		assert(saved.report.analysis.changes.every((c) => c.evidenceLevel === "symbol_only"));
	});
}

test("formal task discards even a parseable body after output truncation", async (t) => {
	const { saved } = await analyze(t, empty, { stopReason: "length" });
	assert.equal(saved.journal?.stop, "output_truncated");
	assert.equal(saved.journal.coverage, undefined);
	assert.equal(saved.state.outcome?.status, "failed");
	assert.equal(saved.report, undefined);
});

test("formal task accepts a reviewed empty result for the target-only excerpt without concluding safety", async (t) => {
	const { saved } = await analyze(t, { ...empty, reviewed: ["r1"] }, { sample: "target-only" });
	assert.equal(saved.report?.impact.kind, "uncertain");
	assert.equal(saved.report.analysis?.changeSource, "none");
	assert.equal(saved.report.analysis.candidateCoverage?.outcome, "empty");
	assert.deepEqual(saved.report.analysis.issues, []);
	assert.deepEqual(saved.report.analysis.changes, []);
	assert.equal(saved.report.analysis.releaseCoverage.status, "incomplete");
});

test("formal task accepts a complete cited behavior without inventing a path or a confirmed impact", async (t) => {
	const quote = "Fix `execaNode()` not running its file when the current process uses `--print`  e747872";
	const { saved } = await analyze(t, {
		...empty,
		changes: [
			{
				releaseId: 416260671,
				evidenceRef: "r4",
				changeType: "behavior",
				exportName: "execaNode",
				importPath: null,
				evidenceSnippet: quote,
			},
		],
	});
	assert.equal(saved.report?.impact.kind, "uncertain");
	assert.equal(saved.report.impact.reason, "missing_import_path");
	assert.equal(saved.report.analysis?.changeSource, "verified_candidate");
	assert.equal(saved.report.analysis.candidateCoverage?.outcome, "omitted");
	assert.equal(saved.report.analysis.changes.length, 1);
	assert.equal(saved.report.analysis.changes[0].evidenceSnippet, quote);
	assert.equal(saved.report.analysis.changes[0].evidenceLevel, "symbol_only");
	assert(saved.report.analysis.issues.includes("omitted_change"));
	assert(!saved.report.analysis.issues.includes("missing_release_review"));
});
