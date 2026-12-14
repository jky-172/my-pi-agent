// Reopen real project B checkpoints with narrower grants and observe I/O outside the task journal.
import assert from "node:assert/strict";
import fs, { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { Message } from "../scripts/analysis-attempt.ts";
import { spawnExperiment } from "../scripts/experiment-child.ts";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { demoAccess, demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { load } from "../src/analysis/store.ts";
import { fixtures } from "../src/dataset.ts";
import { withAgent } from "../src/runtime/startup.ts";

function temporaryDirectory(t: TestContext) {
	const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "quality-revocation-")));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	return directory;
}

function snapshotProbe(t: TestContext, directory: string) {
	const reads = t.mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	t.after(() => {
		reads.mock.restore();
		syncBuiltinESMExports();
	});
	const folder = join(directory, "snapshots") + sep;
	return () => reads.mock.calls.filter((call) => String(call.arguments[0]).startsWith(folder)).length;
}

for (const [phase, next, revoked] of [
	["load_releases", "extract_changes", "project"],
	["find_usage", "assess_impact", "find_symbol_usage"],
] as const) {
	test(`revoking ${revoked} blocks reuse of committed ${phase} on rules takeover`, async (t) => {
		const directory = temporaryDirectory(t);
		const args = [directory, "create", fixtures, "committed", phase];
		let timedOut = false;
		const worker = spawnExperiment("analysis-attempt.ts", args, () => {
			timedOut = true;
		});
		let reached: Message | undefined;
		worker.child.on("message", (message: Message) => {
			reached = message;
			if (message.kind === "boundary") worker.child.kill("SIGKILL");
		});
		try {
			await worker.closed;
		} finally {
			await worker.cleanup();
		}
		assert(!timedOut);
		assert.equal(worker.child.signalCode, "SIGKILL", worker.stderr());
		assert.equal(reached?.kind, "boundary");
		assert.partialDeepStrictEqual(reached.observation.trace.at(-1), { kind: "committed", phase, next });
		const initial = reached.observation.before;
		assert(initial);
		const { ownerId, analysisId, projectId, projectSnapshotRef } = initial.input;
		assert.equal(projectId, "project-b");
		assert.equal(initial.input.agent, undefined);

		const snapshotReads = snapshotProbe(t, directory);
		// Positive control before revocation exercises the production loader and canonical path.
		load(directory, projectSnapshotRef);
		const beforeRevocation = snapshotReads();
		assert.equal(beforeRevocation, 1);
		const githubRequest = t.mock.fn(async () => Response.json([]));
		const respond = t.mock.fn(() => fauxAssistantMessage("{}"));
		await withAgent(
			directory,
			async (host) => {
				const before = await host.lookupAnalysis(ownerId, analysisId);
				assert(before);
				assert.equal(before.taskId, initial.taskId);
				assert.equal(before.state.status, "pending");
				assert.equal(before.state.checkpoint.phase, next);
				assert.equal(before.evidence.at(-1)?.kind, phase);
				host.harness.resume();
				await host.harness.waitForTask(before.taskId, context);
				const after = await host.lookupAnalysis(ownerId, analysisId);
				assert.equal(after?.state.outcome?.status, "failed");
				assert.partialDeepStrictEqual(after.state.outcome.error.detail, { code: "scope_denied", phase: next });
				assert.deepEqual(after.evidence, before.evidence);
				assert.equal(after.report, undefined);
				if (revoked === "project") assert.equal(await host.traceAnalysis(ownerId, analysisId), undefined);
			},
			{
				tools: {
					authorize: (scope) => revoked !== "project" && demoAccess(scope),
					allowTool: (_scope, name) => name !== revoked,
					githubRequest,
					resolveModel: () => scriptedModel([respond]),
				},
			},
		);
		assert.equal(snapshotReads() - beforeRevocation, 0);
		assert.equal(githubRequest.mock.callCount(), 0);
		assert.equal(respond.mock.callCount(), 0);
	});
}

for (const phase of ["find_usage", "finalize"] as const) {
	test(`rules cannot commit ${phase} if query permission ends after computing the result`, async (t) => {
		const directory = temporaryDirectory(t);
		let allowed = true;
		const saved = await withAgent(
			directory,
			async (host) => {
				const input = freezeInput(directory, demoRequest("revoke"));
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
				return host.lookupAnalysis(input.ownerId, input.analysisId);
			},
			{
				onTrace(event) {
					if (event.kind === "computed" && event.phase === phase) allowed = false;
				},
				tools: { allowTool: (_scope, name) => name !== "find_symbol_usage" || allowed },
			},
		);
		assert.equal(allowed, false);
		assert.equal(saved?.state.outcome?.status, "failed");
		assert.partialDeepStrictEqual(saved.state.outcome.error.detail, { code: "scope_denied", phase });
		assert.equal(saved.evidence.at(-1)?.kind, phase === "find_usage" ? "extract_changes" : "assess_impact");
		assert.equal(saved.report, undefined);
	});
}

for (const phase of ["extract_changes", "agent_analysis", "finalize"] as const) {
	test(`revocation in the authorized observer must precede every ${phase} snapshot read`, async (t) => {
		const directory = temporaryDirectory(t);
		const frozen = freezeInput(directory, demoRequest("observer"));
		const input = phase === "agent_analysis" ? { ...frozen, agent: settings("faux", "prepared", {}) } : frozen;
		const count = snapshotProbe(t, directory);
		let prior: number | undefined;
		const respond = t.mock.fn(() => fauxAssistantMessage("{}"));
		const saved = await withAgent(
			directory,
			async (host) => {
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
				return host.lookupAnalysis(input.ownerId, input.analysisId);
			},
			{
				onTrace(event) {
					if (event.kind === "authorized" && event.phase === phase) prior = count();
				},
				tools: {
					authorize: (s) => prior === undefined && demoAccess(s),
					resolveModel: () => scriptedModel([respond]),
				},
			},
		);
		assert(prior !== undefined && prior > 0);
		assert.equal(count() - prior, 0);
		assert.equal(respond.mock.callCount(), 0);
		assert.equal(saved?.state.outcome?.status, "failed");
		assert.partialDeepStrictEqual(saved.state.outcome.error.detail, { code: "scope_denied", phase });
		assert.equal(saved.report, undefined);
	});
}
