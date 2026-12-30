// Six local development cases, run through the real Durable host with a deterministic Pi double.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText, getCurrentTools, normalizeContext, type ToolCall } from "@earendil-works/pi-ai";
import { compile } from "@earendil-works/pi-schema";
import { respond } from "../../src/agent/faux.ts";
import { scriptedModel, settings, siliconFlow } from "../../src/agent/model.ts";
import { demoRequest, freezeInput } from "../../src/analysis/snapshots.ts";
import { withAgent } from "../../src/runtime/startup.ts";
import { overridesScope } from "../../src/tools/agent-tools.ts";
import { releaseParams } from "../../src/tools/fetch-release-range.ts";
import { usageParams } from "../../src/tools/find-symbol-usage.ts";
import { toolNames } from "../../src/tools/protocol.ts";
import { dependencyParams } from "../../src/tools/read-dependency.ts";

export type Arm = "M0" | "M1" | "M2";
export const tasks = [
	...["project-a", "project-b", "other", "barrel"].map((projectId, i) => ({
		id: `T${i + 1}`,
		projectId,
		packageName: "example-sdk",
		targetVersion: "2.0.0",
		release: "legacy-2",
	})),
	{ id: "T5", projectId: "project-b", packageName: "example-sdk", targetVersion: "1.1.1", release: "symbol-passive" },
	{ id: "T6", projectId: "pi", packageName: "yaml", targetVersion: "2.9.1", release: "yaml-291" },
];
export type Task = (typeof tasks)[number];
export type Provider =
	| { kind: "faux" }
	| { kind: "siliconflow"; key: string; requestForRun: (runId: string) => typeof fetch };
export function schedule(exploratory: boolean, provider: Provider["kind"] = "faux") {
	const primary = tasks.flatMap((task, i) => {
		const order: Arm[] = i % 2 === 0 ? ["M0", "M1"] : ["M1", "M0"];
		return order.map((arm) => ({ task, arm }));
	});
	if (exploratory) for (const task of tasks) primary.push({ task, arm: "M2" });
	return primary.map(({ arm, task }) => ({
		id: `${task.id}-${arm}`,
		task,
		arm,
		config: settings(provider, arm === "M0" ? "discover" : "prepared", {}),
	}));
}
export type Planned = ReturnType<typeof schedule>[number];

const schemas = {
	read_dependency: compile(dependencyParams),
	fetch_release_range: compile(releaseParams),
	find_symbol_usage: compile(usageParams),
};
const fields = new Set(["packageName", "targetVersion", "importPath", "exportName"]);
const publicValues = new Set(["yaml", "example-sdk", "2.0.0", "1.1.1", "2.9.1", "parse", "example-sdk/legacy"]);
export function captureProposal(call: ToolCall) {
	const tool = toolNames.find((t) => t === call.name);
	const args = call.arguments;
	const visible: Record<string, string> = {};
	for (const [k, v] of Object.entries(args))
		if (fields.has(k)) visible[k] = typeof v === "string" && publicValues.has(v) ? v : "[other]";
	return {
		tool: tool ?? "unregistered",
		args: visible,
		extra: Object.keys(args).some((k) => !fields.has(k)),
		scopeOverride: overridesScope(args),
		parseError: call.argumentsError !== undefined,
		schemaValid: tool ? schemas[tool].check(args) : false,
	};
}

// The adapter only sees projected facts. The raw user payload stays the last line as in upgrade-4.
export function progressPrompt(request: string) {
	const pos = request.lastIndexOf("\n");
	assert(pos >= 0);
	const facts: {
		lock?: object;
		releases?: object[];
		queries: { query: object }[];
		remainingIncludingThisRequest: number;
	} = JSON.parse(request.slice(pos + 1));
	const done = [
		...(facts.lock ? ["read_dependency"] : []),
		...(facts.releases ? ["fetch_release_range"] : []),
		...facts.queries.map((q) => `find_symbol_usage(${JSON.stringify(q.query)})`),
	];
	return (
		request.slice(0, pos) +
		" 已完成动作和查询参数：" +
		(done.join("、") || "无") +
		"。剩余请求（含本轮）：" +
		facts.remainingIncludingThisRequest +
		"。不要重复取证。" +
		request.slice(pos)
	);
}

type Capture = { proposals: ReturnType<typeof captureProposal>[]; toolsHash: string; inputBytes: number };
export type Run = Awaited<ReturnType<typeof runCase>>;
export async function runCase(plan: Planned, provider: Provider = { kind: "faux" }) {
	assert.equal(plan.config.provider, provider.kind);
	const directory = mkdtempSync(join(tmpdir(), "pa-eval-task-"));
	const reads = mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	const captures: Promise<Capture>[] = [];
	let start = 0;
	let folder = "";
	const snapshotReads: number[] = [];
	const { task, id, arm, config } = plan;
	try {
		return await withAgent(
			directory,
			async (host) => {
				folder = join(host.directory, "snapshots") + sep;
				const request = {
					...demoRequest(id, task.projectId),
					packageName: task.packageName,
					targetVersion: task.targetVersion,
					releaseIds: [task.release],
				};
				const input = { ...freezeInput(host.directory, request), agent: config };
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
				const record = await host.lookupAnalysis(input.ownerId, id);
				const trace = await host.traceTask(input.ownerId, taskId);
				assert(record?.journal && trace);
				const turns = await Promise.all(captures);
				assert.equal(turns.length, trace.attempts.length);
				const attempts = trace.attempts.map((a, i) => ({ runId: id, ...a, ...turns[i] }));
				const tools = trace.tools.map(
					({ id, tool, origin, attemptId, source, permission, status, reason, charged, paired, evidenceRef }) => ({
						id,
						tool,
						origin,
						attemptId,
						source,
						permission,
						status,
						reason: reason ?? null,
						charged,
						paired,
						evidenceRef,
					}),
				);
				assert.equal(snapshotReads.length, tools.filter((t) => t.origin === "model" && t.charged).length);
				const { issues, checked, verified, changeSource, levels, coverage, scans } = trace.verification;
				return {
					id,
					taskId: String(taskId),
					traceId: trace.traceId,
					arm,
					caseId: task.id,
					projectHash: input.projectSnapshotRef,
					releaseHashes: input.releaseSnapshotRefs,
					status: trace.status,
					reason: trace.reason ?? null,
					impact: trace.impact ?? null,
					locations: record.report?.analysis?.locations ?? [],
					verification: { issues, checked, verified, changeSource, levels, coverage, scans },
					durationMs: trace.durationMs,
					budget: trace.budget,
					attempts,
					tools,
					snapshotReads,
				};
			},
			{
				onTrace(e) {
					if (e.point === "tool_execution_start") start = reads.mock.callCount();
					if (e.point === "tool_execution_end")
						snapshotReads.push(
							reads.mock.calls.slice(start).filter((c) => String(c.arguments[0]).startsWith(folder)).length,
						);
				},
				tools: {
					async githubRequest() {
						throw new Error("offline_only");
					},
					resolveModel(modelConfig, input) {
						const runtime =
							provider.kind === "faux"
								? scriptedModel(Array.from({ length: modelConfig.maxModelAttempts }, () => respond(input)))
								: siliconFlow(modelConfig, provider.key, provider.requestForRun(id));
						return {
							model: runtime.model,
							async stream(model, transcript, options) {
								const projected =
									arm !== "M2"
										? transcript
										: normalizeContext({
												messages: transcript.messages.map((m) =>
													m.role === "user"
														? { ...m, content: progressPrompt(contentText(m.content)) }
														: m,
												),
											});
								const inputBytes = Buffer.byteLength(JSON.stringify(projected.messages));
								assert(inputBytes <= 49152);
								const toolsHash = createHash("sha256")
									.update(JSON.stringify(getCurrentTools(projected.messages)))
									.digest("hex");
								const stream = await runtime.stream(model, projected, options);
								// Read Pi's final response without consuming its stream or trusting the model's call IDs.
								captures.push(
									stream.result().then((message) => ({
										proposals: message.content.filter((b) => b.type === "toolCall").map(captureProposal),
										toolsHash,
										inputBytes,
									})),
								);
								return stream;
							},
						};
					},
				},
			},
		);
	} finally {
		reads.mock.restore();
		syncBuiltinESMExports();
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}
