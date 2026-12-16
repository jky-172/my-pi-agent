// Inspect the paused session, or resume a manual session and wait for one analysis.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	AnalysisError,
	demoAccess,
	demoRequest,
	freezeInput,
	subscriptionAnalysisId,
	verifySnapshots,
} from "../src/analysis/snapshots.ts";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { requireManualSession, withAgent } from "../src/runtime/startup.ts";

const [, , directory, command, id, project] = process.argv;
if (!directory || !id || !["create", "status", "checkpoint", "evidence", "resume", "report"].includes(command)) {
	throw new Error("用法  analysis <数据目录> <create|status|checkpoint|evidence|resume|report> <请求 ID> [项目 ID]");
}

try {
	if (subscriptionAnalysisId.test(id)) throw new AnalysisError("scope_denied", "unauthorized_task");
	const result = await withAgent(
		directory,
		async (agent) => {
			const request = demoRequest(id, project);
			const saved = await agent.lookupAnalysis(request.ownerId, id);
			if (saved && !demoAccess(saved.input)) throw new AnalysisError("scope_denied", "unauthorized_task");
			if (command === "create") {
				await requireManualSession(agent.harness);
				// A retry must not silently reconstruct a missing pinned snapshot from the live fixtures.
				if (saved) verifySnapshots(agent.directory, saved.input);
				return agent.submitAnalysis(freezeInput(agent.directory, request));
			}
			if (!saved) throw new Error(`请求 ${id} 不存在`);
			const { state, taskId, input, evidence, restarts, report } = saved;
			switch (command) {
				case "status":
					return { taskId, input, state, restarts };
				case "checkpoint":
					return { taskId, status: state.status, checkpoint: state.checkpoint ?? null };
				case "evidence":
					return { taskId, evidence };
				case "report":
					return { taskId, status: state.status, report: report ?? null };
				case "resume": {
					await requireManualSession(agent.harness);
					agent.harness.resume();
					await agent.harness.waitForTask(taskId, context);
					const finished = await agent.lookupAnalysis(request.ownerId, id);
					if (finished?.state.outcome?.status !== "completed") process.exitCode = 1;
					return { taskId, state: finished?.state };
				}
			}
		},
		{
			onTrace(event) {
				if (event.ownerId === "demo" && event.analysisId === id) console.error(JSON.stringify(event));
			},
		},
	);
	console.log(JSON.stringify(result, null, 2));
} catch (error) {
	console.error(error instanceof AnalysisError ? { code: error.code, message: error.message } : error);
	process.exitCode = error instanceof InstanceBusyError ? 2 : 1;
}
