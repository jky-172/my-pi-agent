// Construct three local reports for the policy drill. No independent labels, credentials or models.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { demoRequest, freezeInput } from "../../src/analysis/snapshots.ts";
import { save } from "../../src/analysis/store.ts";
import { Evolution, scopeKey } from "../../src/evolution/registry.ts";
import type { Agent } from "../../src/runtime/startup.ts";
import { readProject } from "../../src/tools/project.ts";

export async function prepareDrill(agent: Agent) {
	const { directory, evolution, harness } = agent;
	const base = freezeInput(directory, demoRequest("first"));
	const project = readProject(directory, base);
	project.files[0].source +=
		'\nconst { parse: read } = require("example-sdk/legacy");\nread(data);\nfunction shadow(read){read()}';
	const projectSnapshotRef = save(directory, JSON.stringify(project));
	const scope = { ...base, projectSnapshotRef };
	await evolution.settings(scope, { kind: "enable", revision: 0 });
	for (const [request, targetVersion, file] of [
		["first", "2.0.0", "legacy-2"],
		["second", "1.1.0", "symbol"],
		["third", "1.1.1", "symbol-passive"],
	]) {
		const input = freezeInput(directory, { ...demoRequest(request), targetVersion, releaseIds: [file] });
		const { taskId } = await agent.submitAnalysis({ ...input, projectSnapshotRef });
		const done = await harness.waitForTask(taskId, context);
		assert.equal(done.state.outcome.status, "completed");
		await agent.feedback.submit("demo", done.state.outcome.result.reportId, {
			feedbackType: "evidence",
			requestId: request,
			userComment: "",
		});
	}
	await agent.scheduler.tick();
	const saved = await harness.snapshot(Evolution, scopeKey(scope), context);
	assert(saved && saved.signals.length === 3 && saved.batches.length === 1);
	const taskId = saved.batches[0].taskId;
	const done = await harness.waitForTask(taskId, context);
	assert.equal(done.state.outcome.status, "completed");
	assert.equal(done.state.outcome.result.kind, "blocked");
	async function send(raw: unknown) {
		const result = await evolution.govern(scope, raw);
		assert(result);
		assert.equal(result.live, "P0");
		return result;
	}
	return { scope, taskId, send, signalId: saved.signals[2].id };
}
