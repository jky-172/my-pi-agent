// Only the test parent supplies this isolated workbench and kills the child after a stored checkpoint.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { evolutionTaskKind } from "../src/evolution/task.ts";
import { runService } from "../src/runtime/startup.ts";
import { offlineHost } from "../src/web/offline.ts";

assert(process.send);
const host = offlineHost(["demo"]);
await runService(
	process.argv[2],
	async (agent) => {
		const scope = host.scope("demo", "project-b", "example-sdk");
		await agent.evolution.settings(scope, { kind: "enable", revision: 0 });
		for (const version of ["2.0.0", "1.1.0"]) {
			const input = host.analysis(
				"demo",
				`req-${version.replaceAll(".", "-")}`,
				"project-b",
				"example-sdk",
				version,
			);
			assert(input);
			const { agent: _faux, ...staticInput } = input;
			const { taskId } = await agent.submitAnalysis(staticInput);
			const done = await agent.harness.waitForTask(taskId, context);
			assert.equal(done.state.outcome.status, "completed");
			await agent.feedback.submit("demo", done.state.outcome.result.reportId, {
				requestId: input.analysisId,
				feedbackType: "evidence",
				userComment: "",
			});
		}
		await agent.scheduler.tick();
		await agent.harness.closed;
	},
	{
		...host,
		scheduler: { ...host.scheduler, pollMs: 60000 },
		async beforeResume(agent) {
			await host.beforeResume(agent);
			agent.harness.observeCommits({
				advance({ changes }) {
					for (const change of changes) {
						if (change.type !== "task" || change.value.kind !== evolutionTaskKind) continue;
						const state = change.value.state;
						if (state.status === "terminal" || !isDeepStrictEqual(state.checkpoint, { phase: "decide" }))
							continue;
						queueMicrotask(() => {
							process.send?.({ kind: "sealed", taskId: change.value.id });
							Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25000);
						});
					}
				},
				end() {},
			});
		},
	},
);
