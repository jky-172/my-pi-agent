// Exercise real Agent Core, queued task commits, SQLite telemetry and exports with scripted transports only.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage as answer, fauxToolCall as call, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { demoRequest, freezeGithubInput, freezeInput } from "../src/analysis/snapshots.ts";
import type { AnalysisTrace } from "../src/analysis/task.ts";
import { fixtures } from "../src/dataset.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { exportTrace } from "./trace.ts";

export const scenarios = [
	"normal",
	"uncertain",
	"denied",
	"provider",
	"tool_timeout",
	"exhausted",
	"cancel",
	"bad_evidence",
	"invalid",
	"model_timeout",
	"batch",
	"no_store",
	"setup_error",
	"tool_cancel",
] as const;
type Scenario = (typeof scenarios)[number];
const pkg = { packageName: "example-sdk" };
const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
const secret = "sk-FAKE-GOVERNANCE-NEVER-LOG";
const proposal = {
	reviewed: ["r1"],
	locations: [],
	changes: [
		{
			...symbol,
			changeType: "removal",
			releaseId: 200,
			evidenceRef: "r1",
			evidenceSnippet: "Removed `parse` from `example-sdk/legacy`.",
		},
	],
};
const yaml = { ownerId: "demo", analysisId: "timeout", projectId: "pi", packageName: "yaml", targetVersion: "2.9.1" };

export async function runTraceCase(scenario: Scenario) {
	const directory = mkdtempSync(join(tmpdir(), "pi-trace-"));
	const network = scenario === "tool_timeout" || scenario === "tool_cancel";
	const cancel = scenario === "cancel" || scenario === "tool_cancel";
	const batch = scenario === "batch";
	const unavailable = scenario === "no_store";
	const events: AnalysisTrace[] = [];
	let providerRequests = 0,
		httpRequests = 0,
		aborted = 0;
	const waiting = Promise.withResolvers<void>();
	async function block(signal?: AbortSignal | null) {
		assert(signal);
		waiting.resolve();
		if (!signal.aborted)
			await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
		aborted++;
	}
	const respond: FauxResponseFactory = async (_, options) => {
		providerRequests++;
		if (scenario === "provider") return answer("", { stopReason: "error", errorMessage: secret });
		if (scenario === "model_timeout" || scenario === "cancel") await block(options?.signal);
		if (batch)
			return answer(
				Array.from({ length: 5 }, (_, i) => call("find_symbol_usage", { ...pkg, exportName: `parse${i}` })),
				{ stopReason: "toolUse" },
			);
		if (scenario === "denied" && providerRequests === 1)
			return answer(call("read_dependency", { ...pkg, projectId: secret }), { stopReason: "toolUse" });
		if (scenario === "exhausted") return answer(call("read_dependency", pkg), { stopReason: "toolUse" });
		if (scenario === "invalid") return answer(secret);
		if (scenario === "bad_evidence")
			return answer(JSON.stringify({ ...proposal, changes: [{ ...proposal.changes[0], evidenceSnippet: secret }] }));
		if (scenario !== "uncertain" && scenario !== "denied" && providerRequests === 1)
			return answer(call("find_symbol_usage", { ...pkg, ...symbol }), { stopReason: "toolUse" });
		return answer(JSON.stringify(proposal));
	};
	try {
		if (unavailable) mkdirSync(join(directory, "trace.sqlite"));
		const input = {
			...(network
				? freezeGithubInput(directory, yaml, { ...yaml, root: join(fixtures, "projects/pi"), kind: "excerpt" })
				: freezeInput(directory, demoRequest(scenario))),
			agent: settings("faux", batch || scenario === "exhausted" ? "discover" : "prepared", {
				PA_TIMEOUT_MS: scenario === "model_timeout" ? "80" : undefined,
				PA_TOOL_TIMEOUT_MS: scenario === "tool_timeout" ? "150" : undefined,
				PA_MAX_TOOLS: batch ? "2" : undefined,
			}),
		};
		const authorize = (scope: typeof input | Pick<typeof input, "ownerId" | "projectId" | "projectSnapshotRef">) =>
			scope.ownerId === input.ownerId &&
			scope.projectId === input.projectId &&
			scope.projectSnapshotRef === input.projectSnapshotRef;
		const receipt = await withAgent(
			directory,
			async (host) => {
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				if (cancel) {
					await waiting.promise;
					await host.harness.abortTask(taskId, context);
				}
				await host.harness.waitForTask(taskId, context);
				const raw = await host.lookupAnalysis(input.ownerId, input.analysisId);
				assert(raw);
				return {
					taskId,
					status: raw.state.outcome?.status,
					reportId: raw.report?.reportId,
					evidence: raw.evidence.length,
					raw,
				};
			},
			{
				onTrace: (e) => {
					events.push(e);
				},
				tools: {
					authorize,
					resolveModel(config) {
						if (scenario === "setup_error") throw new Error(secret, { cause: { authorization: secret } });
						return scriptedModel(Array.from({ length: config.maxModelAttempts + 1 }, () => respond));
					},
					async githubRequest(_, init) {
						httpRequests++;
						await block(init?.signal);
						throw new Error(secret);
					},
				},
			},
		);
		// Inspect in a fresh process lifetime for the adapters. Never resume when reading.
		const trace = await withAgent(
			directory,
			async (host) => {
				const t = await host.traceTask("demo", receipt.taskId);
				assert(t);
				assert.equal(await host.traceTask("someone-else", receipt.taskId), undefined);
				assert.deepEqual(await host.traceAnalysis("demo", input.analysisId), t);
				assert.equal(t.status, receipt.status);
				assert.equal(t.reportId, receipt.reportId);
				assert.equal(t.evidenceRefs.length, receipt.evidence);
				const path = join(directory, "export.json");
				exportTrace(t, path);
				assert.throws(() => exportTrace(t, path), /trace_export_failed/);
				exportTrace(t, join(directory, "export.md"));
				assert.equal((await host.submitAnalysis(input)).taskId, receipt.taskId);
				assert.deepEqual(await host.traceAnalysis("demo", input.analysisId), t);
				return t;
			},
			{ tools: { authorize } },
		);
		const inspected = [
			JSON.stringify(receipt.raw),
			JSON.stringify(events),
			JSON.stringify(trace),
			readFileSync(join(directory, "export.json"), "utf8"),
			readFileSync(join(directory, "export.md"), "utf8"),
		];
		if (!unavailable) inspected.push(readFileSync(join(directory, "trace.sqlite"), "latin1"));
		const leaks = inspected.filter((x) => x.includes(secret)).length;
		assert.equal(leaks, 0);
		assert.equal(trace.snapshot, input.projectSnapshotRef);
		assert.equal(trace.skillVersion, input.skillVersion);
		assert.equal(trace.config.provider, "faux");
		assert.equal(trace.budget.attempts, providerRequests);
		assert.equal(trace.budget.tokens.total, null);
		assert.equal(trace.observation, unavailable ? "unavailable" : "recorded");
		assert(trace.attempts.every((a) => trace.runs.some((r) => r.id === a.executionId)));
		assert(trace.tools.every((c) => c.attemptId === null || trace.attempts.some((a) => a.attemptId === c.attemptId)));
		const starts = events.filter((e) => e.kind === "phase_started");
		const missing = starts.filter(
			(e) => !trace.phases.some((p) => p.executionId === e.executionId && p.phase === e.phase),
		);
		if (!unavailable) assert.deepEqual(missing, []);
		if (cancel) {
			assert.equal(trace.status, "aborted");
			assert.equal(trace.reason, "cancelled");
			assert.equal(aborted, 1);
		}
		switch (scenario) {
			case "normal":
			case "no_store":
				assert.equal(trace.impact, "affected");
				assert.equal(trace.budget.executed, 3);
				assert.equal(trace.attempts[0].firstTextMs, null);
				assert.notEqual(trace.attempts[1].firstTextMs, null);
				break;
			case "uncertain":
				assert.equal(trace.impact, "uncertain");
				assert(trace.verification.issues.includes("missing_usage_query"));
				break;
			case "denied":
				assert.equal(trace.budget.rejected, 1);
				assert.equal(trace.tools.at(-1)?.status, "scope_denied");
				break;
			case "provider":
			case "setup_error":
				assert.equal(trace.reason, "model_error");
				assert.equal(providerRequests, scenario === "provider" ? 1 : 0);
				break;
			case "tool_timeout":
				assert.equal(httpRequests, 1);
				assert.equal(aborted, 1);
				assert.equal(trace.budget.timeouts, 1);
				assert.equal(trace.budget.httpRequests, 1);
				assert.equal(providerRequests, 0);
				break;
			case "exhausted":
				assert.equal(providerRequests, 4);
				assert.equal(trace.reason, "model_budget_exhausted");
				assert.equal(trace.budget.reused, 3);
				assert.equal(trace.budget.executed, 1);
				assert(receipt.raw.journal?.facts.dependency);
				break;
			case "bad_evidence":
				assert.equal(trace.impact, "uncertain");
				assert(trace.verification.issues.includes("missing_snippet"));
				break;
			case "invalid":
				assert.equal(trace.reason, "invalid_json");
				break;
			case "model_timeout":
				assert.equal(trace.reason, "timeout");
				assert.equal(aborted, 1);
				assert.equal(providerRequests, 1);
				assert.equal(trace.budget.unknown, 1);
				break;
			case "batch":
				assert.equal(trace.budget.executed, 2);
				assert.equal(trace.budget.rejected, 3);
				assert.equal(trace.reason, "tool_budget_exhausted");
				assert.equal(trace.tools.length, 5);
				assert(trace.tools.every((t) => t.paired));
				break;
			case "cancel":
				assert.equal(providerRequests, 1);
				break;
			case "tool_cancel":
				assert.equal(httpRequests, 1);
				assert.equal(providerRequests, 0);
				break;
		}
		return {
			scenario,
			providerRequests,
			httpRequests,
			aborted,
			leakChecks: inspected.length,
			leaks,
			phaseStarts: starts.length,
			missingPhaseSpans: missing.map((e) => e.phase),
			trace,
		};
	} finally {
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

if (import.meta.main) {
	const id = scenarios.find((s) => s === process.argv[2]);
	if (!id) throw new Error("Choose a trace scenario");
	console.log(JSON.stringify(await runTraceCase(id), null, 2));
}
