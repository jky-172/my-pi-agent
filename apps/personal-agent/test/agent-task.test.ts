// Real SQLite/Durable commits and Pi turns, with a scripted provider and public examples only.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage as answer, fauxToolCall as call, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { CommitPublication } from "@earendil-works/pi-durable";
import { promptVersion, scriptedModel, settings } from "../src/agent/model.ts";
import { demoAccess, demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { AnalysisRecords } from "../src/analysis/task.ts";
import { withAgent } from "../src/runtime/startup.ts";

const pkg = { packageName: "example-sdk" };
const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
const change = {
	...symbol,
	releaseId: 200,
	evidenceRef: "r1",
	changeType: "removal",
	evidenceSnippet: "Removed `parse` from `example-sdk/legacy`.",
};
const candidate = { reviewed: ["r1"], changes: [change], locations: [] };
const done = answer(JSON.stringify(candidate));
const find = () => answer(call("find_symbol_usage", { ...pkg, ...symbol }), { stopReason: "toolUse" });

function temp(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "agent-task-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	return dir;
}

async function run(
	t: TestContext,
	steps: FauxResponseStep[],
	options: { project?: string; start?: string; passive?: boolean; attempts?: string } = {},
) {
	const dir = temp(t);
	const submission = demoRequest("upgrade", options.project);
	if (options.passive) {
		submission.targetVersion = "1.1.1";
		submission.releaseIds = ["symbol-passive"];
	}
	const result = await withAgent(
		dir,
		async (host) => {
			const input = {
				...freezeInput(dir, submission),
				agent: settings("faux", options.start, { PA_MAX_ATTEMPTS: options.attempts }),
			};
			const { taskId } = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			return host.lookupAnalysis("demo", "upgrade");
		},
		{ tools: { resolveModel: () => scriptedModel(steps) } },
	);
	assert(result);
	return result;
}

test("A: cold scope and requested tool pairs reach a complete negative scan on A", async (t) => {
	const result = await run(
		t,
		[
			answer(call("read_dependency", pkg), { stopReason: "toolUse" }),
			answer(call("fetch_release_range", { ...pkg, targetVersion: "2.0.0" }), { stopReason: "toolUse" }),
			find(),
			done,
		],
		{ project: "project-a", start: "discover" },
	);
	assert.equal(result.report?.impact.kind, "not_found");
	assert.equal(result.report?.analysis?.attempts, 4);
	assert.equal(result.report?.analysis?.scans[0].status, "complete");
	assert.deepEqual(
		result.journal?.attempts.map((x) => x.injected.locks),
		[0, 1, 1, 1],
	);
});

test("A: seeded task reuses both facts, atomically publishes one report and rejects a changed budget", async (t) => {
	const dir = temp(t);
	const commits: CommitPublication[] = [];
	let calls = 0;
	const input = await withAgent(
		dir,
		async (host) => {
			host.harness.observeCommits({ advance: (p) => commits.push(p), end: () => {} });
			const input = { ...freezeInput(dir, demoRequest("verify")), agent: settings("faux", "prepared", {}) };
			const { taskId } = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			return input;
		},
		{
			tools: {
				resolveModel() {
					calls++;
					return scriptedModel([find(), done]);
				},
			},
		},
	);
	await withAgent(dir, async (host) => {
		const record = await host.lookupAnalysis("demo", "verify");
		assert(record?.report?.analysis);
		const { report, taskId } = record;
		assert.equal(report.impact.kind, "affected");
		assert.equal(report.analysis?.locations[0].localName, "parseLegacy");
		assert.equal(report.analysis?.promptVersion, promptVersion);
		assert.equal(report.analysis?.attempts, 2);
		assert.equal(report.evidenceRefs.length, 5);
		assert.deepEqual(
			record.journal?.attempts.map((x) => x.injected.releases),
			[1, 1],
		);
		assert.equal(record.journal?.calls.length, 1);
		assert.equal(report.analysis?.toolCalls, 3);
		assert.deepEqual(await host.submitAnalysis(input), { taskId, reportId: report.reportId });
		await assert.rejects(host.submitAnalysis({ ...input, agent: { ...input.agent, maxModelAttempts: 3 } }), {
			code: "request_conflict",
		});
		const saved = commits.filter((p) =>
			p.changes.some(
				(c) =>
					c.type === "document" &&
					c.kind === "change" &&
					c.record.kind === AnalysisRecords.definition.kind &&
					c.value.report,
			),
		);
		assert.equal(saved.length, 1);
		assert(
			saved[0].changes.some(
				(c) => c.type === "task" && c.value.id === taskId && c.value.state.outcome?.status === "completed",
			),
		);
	});
	assert.equal(calls, 1);
});

test("B: a valid candidate without project evidence cannot decide project safety", async (t) => {
	const result = await run(t, [done]);
	assert.equal(result.report?.impact.kind, "uncertain");
	assert.deepEqual(result.report?.analysis?.issues, ["missing_usage_query"]);
});

test("B: a claim from an empty cold context does not produce a report", async (t) => {
	const result = await run(t, [done], { start: "discover" });
	assert.equal(result.journal?.stop, "missing_dependency_evidence");
	assert.equal(result.state.outcome?.status, "failed");
	assert(!result.report);
});

test("E: a model location is discarded even with a verified matching removal", async (t) => {
	const fake = { ...symbol, file: "private/secret.ts", line: 99, column: 1, localName: "parse" };
	const result = await run(t, [find(), answer(JSON.stringify({ ...candidate, locations: [fake] }))]);
	assert.equal(result.report?.impact.kind, "uncertain");
	assert.equal(result.report?.analysis?.locations[0].line, 1);
	assert.deepEqual(result.report?.analysis?.issues, ["unverified_location"]);
	assert.doesNotMatch(JSON.stringify(result), /private\/secret/);
});

test("F: a downstream alias cannot fill a missing upstream path", async (t) => {
	const invented = { ...change, releaseId: 111, evidenceSnippet: "The `parse` function has been removed." };
	const result = await run(
		t,
		[
			answer(call("find_symbol_usage", { ...pkg, exportName: "parse" }), { stopReason: "toolUse" }),
			answer(JSON.stringify({ ...candidate, changes: [invented] })),
		],
		{ passive: true },
	);
	assert.partialDeepStrictEqual(result.report?.impact, {
		kind: "uncertain",
		reason: "missing_import_path",
		evidenceLevel: "symbol_only",
	});
	assert.deepEqual(result.report?.analysis?.issues, ["unsupported_import_path"]);
	assert.equal(result.report?.analysis?.changes[0].evidenceLevel, "symbol_only");
});

test("F: replay the bad single-backtick quote without treating it as a verified model change", async (t) => {
	const broken = { ...change, releaseId: 111, evidenceSnippet: "`", importPath: null };
	const result = await run(t, [answer(JSON.stringify({ ...candidate, changes: [broken] }))], { passive: true });
	assert.partialDeepStrictEqual(result.report?.impact, {
		kind: "uncertain",
		evidenceLevel: "symbol_only",
		reason: "missing_import_path",
	});
	assert.equal(result.report?.analysis?.changeSource, "independent_symbols");
	assert.equal(result.report?.analysis?.changes[0].evidenceSnippet, "The `parse` function has been removed.");
	assert(result.report.analysis.issues.includes("unverified_change"));
	assert(result.report.analysis.issues.includes("missing_usage_query"));
});

test("G: a terminal model ceiling preserves the completed tool query and reservation", async (t) => {
	const result = await run(t, [find(), done], { attempts: "1" });
	assert.equal(result.journal?.stop, "model_budget_exhausted");
	assert.equal(result.journal?.facts.queries[0].matches[0].localName, "parseLegacy");
	assert.equal(result.journal.attempts.length, 1);
	assert.equal(result.state.outcome?.status, "failed");
	assert(!result.report);
});

for (const [text, reason] of [
	["invalid-private", "invalid_json"],
	['{"impactLevel":"none"}', "invalid_schema"],
])
	test(`H: ${reason} is terminal without persisting untrusted text`, async (t) => {
		const result = await run(t, [answer(text)]);
		assert.equal(result.journal?.stop, reason);
		assert(!result.report);
		assert.doesNotMatch(JSON.stringify(result), /invalid-private|impactLevel/);
	});

test("I: real abortTask closes the in-flight stream, preserves committed facts and schedules no follow-up", async (t) => {
	const dir = temp(t);
	let arrived!: () => void;
	const streaming = new Promise<void>((resolve) => {
		arrived = resolve;
	});
	let closed = false;
	const result = await withAgent(
		dir,
		async (host) => {
			const { taskId } = await host.submitAnalysis({
				...freezeInput(dir, demoRequest("cancel")),
				agent: settings("faux", "prepared", {}),
			});
			host.harness.resume();
			await streaming;
			await host.harness.abortTask(taskId, context);
			await host.harness.waitForTask(taskId, context);
			return host.lookupAnalysis("demo", "cancel");
		},
		{
			tools: {
				resolveModel: () =>
					scriptedModel([
						find(),
						async (_ctx, options) => {
							arrived();
							await new Promise<void>((resolve) =>
								options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
							);
							closed = true;
							return done;
						},
					]),
			},
		},
	);
	assert(closed);
	assert.equal(result?.state.outcome?.status, "aborted");
	assert.equal(result?.journal?.facts.queries.length, 1);
	assert.equal(result?.journal?.attempts.length, 2);
	assert.equal(result.journal.attempts[1].status, "unknown");
	assert.equal(result.journal.stop, "cancelled");
	assert(!result.report);
});

test("the tool limit includes preparation and survives the first committed read", async (t) => {
	const dir = temp(t);
	const result = await withAgent(dir, async (host) => {
		const { taskId } = await host.submitAnalysis({
			...freezeInput(dir, demoRequest("one")),
			agent: settings("faux", "prepared", { PA_MAX_TOOLS: "1" }),
		});
		host.harness.resume();
		await host.harness.waitForTask(taskId, context);
		return host.lookupAnalysis("demo", "one");
	});
	assert.equal(result?.journal?.stop, "tool_budget_exhausted");
	assert.equal(result?.journal?.preparation.length, 1);
	assert.equal(result?.journal?.attempts.length, 0);
	assert.equal(result?.evidence.length, 1);
});

test("a revoked authorization after reservation prevents provider execution", async (t) => {
	const dir = temp(t);
	let allowed = true,
		sent = false;
	const result = await withAgent(
		dir,
		async (host) => {
			const { taskId } = await host.submitAnalysis({
				...freezeInput(dir, demoRequest("revoke")),
				agent: settings("faux", "prepared", {}),
			});
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			return host.lookupAnalysis("demo", "revoke");
		},
		{
			onTrace: (e) => {
				if (e.point === "reserved") allowed = false;
			},
			tools: {
				authorize: (s) => allowed && demoAccess(s),
				resolveModel: () =>
					scriptedModel([
						() => {
							sent = true;
							return done;
						},
					]),
			},
		},
	);
	assert(!sent);
	assert.equal(result?.state.outcome?.status, "failed");
	assert.equal(result?.journal?.stop, "scope_denied");
	assert(!result.report);
});
