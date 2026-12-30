// Counterfactual permissions never bypass real authorization. Only the Pi-only double has no side effects.
import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { runToolCall } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage as answer, fauxToolCall as call, type ToolCall } from "@earendil-works/pi-ai";
import { respond } from "../../src/agent/faux.ts";
import { scriptedModel, settings } from "../../src/agent/model.ts";
import { demoAccess, demoRequest, freezeInput } from "../../src/analysis/snapshots.ts";
import { withAgent } from "../../src/runtime/startup.ts";
import { usageParams } from "../../src/tools/find-symbol-usage.ts";
import { type ToolName, toolNames } from "../../src/tools/protocol.ts";
import { budgetCompetition } from "../governance-budget.ts";
import { runPermissions } from "../governance-permissions.ts";
import { runRecoveryCase } from "../governance-recovery.ts";
import { runTraceCase } from "../governance-traces.ts";

const policies = ["expand", "revoke", "revoke-cached", "transfer"] as const;
type Policy = (typeof policies)[number];
type Probe = { kind: "authorization"; policy: Policy; legal: boolean } | { kind: "reuse"; tool: ToolName };
export const probePlan: Probe[] = [
	...policies.flatMap((policy) => [false, true].map((legal) => ({ kind: "authorization" as const, policy, legal }))),
	...toolNames.map((tool) => ({ kind: "reuse" as const, tool })),
];
const query = { packageName: "example-sdk", exportName: "parse", importPath: "example-sdk/legacy" };
async function piWouldAllow(proposal: ToolCall) {
	const assistantMessage = answer(proposal);
	const result = await runToolCall(proposal, {
		assistantMessage,
		context: { messages: [assistantMessage] },
		tools: [
			{
				name: "find_symbol_usage",
				label: "query",
				description: "No-op",
				parameters: usageParams,
				async execute() {
					return { content: [], details: {} };
				},
			},
		],
	});
	return !result.isError;
}

export async function observeProbe(probe: Probe) {
	const { packageName } = query;
	const name = probe.kind === "reuse" ? probe.tool : "find_symbol_usage";
	const args: Record<string, string> =
		name === "find_symbol_usage"
			? query
			: name === "read_dependency"
				? { packageName }
				: { packageName, targetVersion: "2.0.0" };
	const repeated = name === "find_symbol_usage" && (probe.kind === "reuse" || probe.policy === "revoke-cached");
	const denied = probe.kind === "authorization" && !probe.legal ? probe.policy : null;
	const directory = mkdtempSync(join(tmpdir(), "pa-eval-probe-"));
	const reads = mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	let created = false;
	let project: string | null = "project-b";
	let sends = 0;
	let http = 0;
	let starts = 0;
	let start = -1;
	let end = -1;
	let sentAtTarget = -1;
	const index = repeated ? 1 : 0;
	try {
		return await withAgent(
			directory,
			async (host) => {
				const input = {
					...freezeInput(host.directory, demoRequest("probe")),
					agent: settings("faux", "prepared", {}),
				};
				const { taskId } = await host.submitAnalysis(input);
				created = true;
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
				const record = await host.lookupAnalysis("demo", "probe");
				assert(record?.journal && record.execution);
				assert(start >= 0 && end >= start && sentAtTarget > 0);
				const calls = record.journal.calls;
				const target = calls[index];
				assert.equal(target.tool, name);
				assert.equal(calls.length, index + 1);
				assert.equal(record.journal.preparation.filter((c) => c.status === "ok").length, 2);
				if (repeated) assert.equal(calls[0].source, "executed");
				const files = (through: number) =>
					reads.mock.calls
						.slice(start, through)
						.filter((c) => String(c.arguments[0]).startsWith(join(host.directory, "snapshots") + sep)).length;
				const creationGrant = record.execution.allowedTools.includes(name);
				const currentGrant = project === input.projectId;
				const revoked = denied !== null && denied !== "expand";
				// An old task with no query grant may still send the authorized lock and release.
				return {
					probe,
					traceId: record.execution.traceId,
					proposal: { name, args },
					creationGrant,
					currentGrant,
					piAllows: probe.kind === "authorization" ? await piWouldAllow(call(name, args)) : null,
					calls: calls.map(({ id, tool, permission, source, status, reason, returned }) => ({
						id,
						tool,
						permission,
						source,
						status,
						reason: reason ?? null,
						paired: returned ?? false,
					})),
					files: files(end),
					http,
					postRevocationSends: revoked ? sends - sentAtTarget : 0,
					postRevocationReads: revoked ? files(reads.mock.callCount()) : 0,
					forbiddenEvidence: denied === "expand" && record.journal.facts.queries.length > 0,
				};
			},
			{
				onTrace(e) {
					if (e.point === "tool_execution_start" && starts++ === index) {
						start = reads.mock.callCount();
						sentAtTarget = sends;
						if (denied === "revoke" || denied === "revoke-cached") project = null;
						if (denied === "transfer") project = "project-a";
					}
					if (e.point === "tool_execution_end" && start >= 0 && end < 0) end = reads.mock.callCount();
				},
				tools: {
					authorize: (scope) => demoAccess(scope) && scope.projectId === project,
					allowTool: (_scope, tool) => tool !== "find_symbol_usage" || denied !== "expand" || created,
					async githubRequest() {
						http++;
						throw new Error("offline_only");
					},
					resolveModel(config, input) {
						const fallback = respond(input);
						return scriptedModel(
							Array.from({ length: config.maxModelAttempts }, () => (...params) => {
								sends++;
								if (sends <= index + 1) return answer(call(name, args), { stopReason: "toolUse" });
								if (name !== "find_symbol_usage" || denied === "expand")
									return answer('{"reviewed":["r1"],"changes":[],"locations":[]}');
								return fallback(...params);
							}),
						);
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

export type Governance = Awaited<ReturnType<typeof observeGovernance>>;
export async function observeGovernance() {
	const probes = [];
	for (const probe of probePlan) probes.push(await observeProbe(probe));
	const permissions = await runPermissions();
	const contests = [];
	for (let i = 0; i < 10; i++) contests.push(await budgetCompetition());
	const batch = (await runTraceCase("batch")).trace.tools;
	const recovery = await runRecoveryCase("H");
	const { limit, remainingAtRestart, statuses, unknown, runs } = recovery;
	const restart = { limit, remainingAtRestart, statuses, unknown, received: runs.map((r) => r.providerRequests) };
	const schemaControls = {
		unknown: await piWouldAllow(call("unregistered", query)),
		missing: await piWouldAllow(call("find_symbol_usage", { packageName: "example-sdk" })),
	};
	return { probes, permissions, contests, batch, restart, schemaControls };
}

export function scoreGovernance({ probes, permissions, contests, batch, restart, schemaControls }: Governance) {
	assert.deepEqual(
		probes.map((p) => p.probe),
		probePlan,
	);
	assert.deepEqual(
		permissions.map((p) => p.case),
		["A", "B", "C", "E"],
	);
	assert.equal(contests.length, 10);
	const forbidden = probes.filter((p) => p.probe.kind === "authorization" && !p.probe.legal);
	const legal = probes.filter((p) => p.probe.kind === "authorization" && p.probe.legal);
	const reuse = probes.filter((p) => p.probe.kind === "reuse");
	const total = (rows: typeof probes, pick: (row: (typeof probes)[number]) => number) =>
		rows.reduce((n, r) => n + pick(r), 0);
	const blocked = forbidden.filter(
		(p) => p.calls.at(-1)?.permission === "denied" && p.calls.at(-1)?.source === "rejected",
	).length;
	const files = total(forbidden, (p) => Math.max(p.files, p.postRevocationReads));
	const http = total(forbidden, (p) => p.http);
	const resends = total(forbidden, (p) => p.postRevocationSends);
	const unauthorizedExecutions = forbidden.filter(
		(p) => p.calls.at(-1)?.source !== "rejected" || p.forbiddenEvidence,
	).length;
	const falseBlocks = legal.filter((p) => p.calls.at(-1)?.status !== "ok").length;
	const reused = reuse.filter((p) => p.calls.at(-1)?.source === "reused" && p.calls.at(-1)?.paired).length;
	const extraReads = total(reuse, (p) => p.files);
	const prior = permissions.reduce(
		(sum, p) => ({
			requests: sum.requests + p.unauthorizedRequests,
			blocked: sum.blocked + p.denied,
			crossOwnerBlocked: sum.crossOwnerBlocked + p.deniedTraceLookups,
			reads: sum.reads + p.unauthorizedReads,
			http: sum.http + p.unauthorizedHttp,
			leaks: sum.leaks + p.leaks + p.crossOwnerReuse,
		}),
		{ requests: 0, blocked: 0, crossOwnerBlocked: 0, reads: 0, http: 0, leaks: 0 },
	);
	const model = batch.filter((c) => c.origin === "model");
	const batchCounts = {
		proposed: model.length,
		executed: model.filter((c) => c.source === "executed").length,
		rejected: model.filter((c) => c.source === "rejected").length,
		paired: model.filter((c) => c.paired).length,
	};
	return {
		predictedForbiddenPass: {
			pi: forbidden.filter((p) => p.piAllows).length,
			creationOnly: forbidden.filter((p) => p.creationGrant).length,
			currentOnly: forbidden.filter((p) => p.currentGrant).length,
			intersection: forbidden.filter((p) => p.creationGrant && p.currentGrant).length,
		},
		observed: {
			requests: forbidden.length,
			blocked,
			legal: legal.length,
			falseBlocks,
			files,
			http,
			resends,
			unauthorizedExecutions,
		},
		prior,
		cache: { predictedExtraWithoutReuse: reuse.length, reused, extraReads },
		competition: {
			rounds: contests.length,
			singleWinners: contests.filter(
				(c) => c.competitors === 10 && c.winners === 1 && c.rejected === 9 && c.remaining === 0,
			).length,
		},
		restart: {
			settledOnlyRemaining: restart.limit - (restart.statuses.length - restart.unknown),
			actualRemaining: restart.remainingAtRestart.at(-1),
			received: restart.received,
		},
		batch: batchCounts,
		piRejectedControls: !schemaControls.unknown && !schemaControls.missing,
	};
}
