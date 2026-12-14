// Durable integration using public fixtures and scripted HTTP only.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { inspectAnalysis } from "../scripts/tools.ts";
import { demoRequest, freezeGithubInput, freezeInput, snapshotPath } from "../src/analysis/snapshots.ts";
import type { AnalysisTrace } from "../src/analysis/task.ts";
import { fixtures } from "../src/dataset.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { readRelease } from "../src/tools/fetch-release-range.ts";
import type { ProjectScope } from "../src/tools/protocol.ts";

function grantScope(input: ProjectScope) {
	return (scope: ProjectScope) =>
		scope.ownerId === input.ownerId &&
		scope.projectId === input.projectId &&
		scope.projectSnapshotRef === input.projectSnapshotRef;
}

function temporary(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "tools-durable-"));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	return directory;
}
const yaml = { ownerId: "demo", projectId: "pi", analysisId: "live", packageName: "yaml", targetVersion: "2.9.1" };
const grant = { kind: "excerpt" as const, ownerId: "demo", projectId: "pi", root: join(fixtures, "projects/pi") };
const record = {
	id: 17,
	tag_name: "v2.9.1",
	published_at: "2026-10-01T00:00:00Z",
	draft: false,
	prerelease: false,
	html_url: "https://github.com/eemeli/yaml/releases/tag/v2.9.1",
	body: "Removed `parse` from `yaml`.",
};

test("both Durable reports cite their own committed evidence and only the legacy path hits B", async (t) => {
	const directory = temporary(t);
	const trace: AnalysisTrace[] = [];
	await withAgent(
		directory,
		async (agent) => {
			for (const project of ["project-a", "project-b"]) {
				const input = freezeInput(agent.directory, demoRequest(project, project));
				const { control, report, evidence } = await inspectAnalysis(agent, input);
				assert.equal(control.packageHits, 1);
				assert.equal(control.legacyHits, project === "project-b" ? 1 : 0);
				assert.equal(control.parses, 1);
				assert.equal(report.impact.kind, project === "project-b" ? "affected" : "not_found");
				assert.deepEqual(
					report.evidenceRefs,
					evidence.map((e) => `${report.taskId}/${e.kind}`),
				);
				const usage = evidence.find((e) => e.kind === "find_usage");
				assert(usage);
				assert.equal(usage.value.complete, true);
				assert.equal(usage.value.queries[0].query.importPath, "example-sdk/legacy");
				assert.equal(usage.value.imports.length, control.legacyHits);
				if (report.impact.kind === "affected") assert.deepEqual(report.impact.location, control.matches[0]);
				assert.deepEqual(report.releaseSnapshotRefs, input.releaseSnapshotRefs);
			}
		},
		{ onTrace: (e) => trace.push(e) },
	);
	assert.deepEqual(
		trace.flatMap((e) => (e.tool ? [e.tool.toolName] : [])),
		Array(2).fill(["read_dependency", "fetch_release_range", "find_symbol_usage"]).flat(),
	);
});

test("revocation while paused blocks resumed tasks before snapshot access or evidence writes", async (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, demoRequest("paused"));
	const { taskId } = await withAgent(directory, (agent) => agent.submitAnalysis(input));
	unlinkSync(snapshotPath(directory, input.projectSnapshotRef));
	const trace: AnalysisTrace[] = [];
	await withAgent(
		directory,
		async (agent) => {
			await agent.harness.waitForTask(taskId, context);
			const saved = await agent.lookupAnalysis("demo", "paused");
			assert.equal(saved?.state.outcome?.status, "failed");
			assert.partialDeepStrictEqual(saved.state.outcome.error.detail, { code: "scope_denied", retryable: false });
			assert.deepEqual(saved.evidence, []);
			assert.equal(saved.report, undefined);
		},
		{ tools: { authorize: () => false }, onTrace: (e) => trace.push(e) },
	);
	assert.equal(trace.filter((e) => e.tool).length, 0);
});

test("reject a mismatched grant before inspecting its root or publishing snapshots", (t) => {
	const directory = temporary(t);
	for (const change of [{ ownerId: "other" }, { projectId: "another" }])
		assert.throws(
			() => freezeGithubInput(directory, { ...yaml, ...change }, { ...grant, root: join(directory, "missing") }),
			{ code: "scope_denied" },
		);
	assert.deepEqual(readdirSync(directory), []);
});

test("a published HTTP snapshot survives a new guarded session and an excerpt cannot establish impact", async (t) => {
	const directory = temporary(t);
	const input = freezeGithubInput(directory, yaml, grant);
	const request = t.mock.fn(async () => Response.json([record]));
	const run = await withAgent(directory, (agent) => inspectAnalysis(agent, input), {
		tools: { githubRequest: request, authorize: grantScope(input) },
	});
	assert.equal(run.report.impact.kind, "uncertain");
	assert.equal(run.report.impact.reason, "incomplete_scan");
	const [ref] = run.report.releaseSnapshotRefs;
	assert.equal(readRelease(directory, ref).release.rawBody, record.body);
	const saved = await withAgent(directory, (agent) => inspectAnalysis(agent, input), {
		tools: { authorize: grantScope(input) },
	});
	assert.deepEqual(saved, run);
	assert.equal(request.mock.callCount(), 1);
	await assert.rejects(
		withAgent(directory, (agent) => inspectAnalysis(agent, input)),
		/scope_denied/,
	);
});

test("a failed next page makes even a matching target uncertain", async (t) => {
	const directory = temporary(t);
	const input = freezeGithubInput(directory, yaml, grant);
	let count = 0;
	const githubRequest = async () =>
		++count === 1
			? Response.json([record], { headers: { Link: '<https://example.invalid>; rel="next"' } })
			: new Response("private", { status: 503 });
	const run = await withAgent(directory, (agent) => inspectAnalysis(agent, input), {
		tools: { githubRequest, authorize: grantScope(input) },
	});
	assert.equal(count, 2);
	assert.equal(run.report.impact.kind, "uncertain");
	assert.equal(run.report.impact.reason, "http_error");
	assert.equal(run.report.impact.candidates?.length, 1);
});

test("missing project snapshot stops the next phase before an HTTP request", async (t) => {
	const directory = temporary(t);
	const input = freezeGithubInput(directory, yaml, grant);
	const githubRequest = t.mock.fn(async () => Response.json([record]));
	await withAgent(
		directory,
		async (agent) => {
			const { taskId } = await agent.submitAnalysis(input);
			await agent.harness.waitForTask(taskId, context);
			const saved = await agent.lookupAnalysis(yaml.ownerId, yaml.analysisId);
			assert.equal(saved?.state.outcome?.status, "failed");
			assert.partialDeepStrictEqual(saved.state.outcome.error.detail, {
				code: "snapshot_missing",
				phase: "load_releases",
			});
		},
		{
			tools: { githubRequest, authorize: grantScope(input) },
			onTrace: (e) => {
				if (e.kind === "committed" && e.phase === "read_dependency")
					unlinkSync(snapshotPath(directory, input.projectSnapshotRef));
			},
		},
	);
	assert.equal(githubRequest.mock.callCount(), 0);
});

test("a missing release on resuming extraction cannot be replaced by a fresh network read", async (t) => {
	const directory = temporary(t);
	const input = freezeGithubInput(directory, yaml, grant);
	const request = t.mock.fn(async () => Response.json([record]));
	await withAgent(
		directory,
		async (agent) => {
			const { taskId } = await agent.submitAnalysis(input);
			await agent.harness.waitForTask(taskId, context);
			const saved = await agent.lookupAnalysis(yaml.ownerId, yaml.analysisId);
			assert.equal(saved?.state.outcome?.status, "failed");
			assert.partialDeepStrictEqual(saved.state.outcome.error.detail, {
				code: "snapshot_missing",
				phase: "extract_changes",
			});
			assert.equal(saved.report, undefined);
			assert.equal(saved.evidence.length, 2);
		},
		{
			tools: { githubRequest: request, authorize: grantScope(input) },
			onTrace: (event) => {
				if (event.kind === "committed" && event.phase === "load_releases") {
					for (const file of readdirSync(join(directory, "snapshots")))
						if (!file.startsWith(input.projectSnapshotRef)) unlinkSync(join(directory, "snapshots", file));
				}
			},
		},
	);
	assert.equal(request.mock.callCount(), 1);
});
