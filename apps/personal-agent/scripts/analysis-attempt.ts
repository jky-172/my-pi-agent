// One child invocation, paused synchronously only when a requested trace event is reached.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import type { AnalysisTrace } from "../src/analysis/task.ts";
import { type Agent, type Lifecycle, withAgent } from "../src/runtime/startup.ts";

export type Stored = NonNullable<Awaited<ReturnType<Agent["lookupAnalysis"]>>>;
export type Observation = {
	lifecycle: Lifecycle[];
	trace: AnalysisTrace[];
	before?: Stored;
	submissions: number;
};
export type Message = { kind: "boundary" | "finished"; observation: Observation };

const [, , directory, mode, root, event, phase] = process.argv;
assert(process.send && directory && mode && root);
const request = demoRequest("upgrade");
const observation: Observation = { lifecycle: [], trace: [], submissions: 0 };

function freeze(): never {
	process.send?.({ kind: "boundary", observation } satisfies Message);
	// Prevent a second phase or the rest of a commit callback from running before the parent kills us.
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45_000);
	process.exit(3);
}

await withAgent(
	directory,
	async (agent) => {
		let submitted: Stored["taskId"] | undefined;
		if (mode !== "resume") {
			const input = freezeInput(agent.directory, request, root);
			const ids = await Promise.all(
				Array.from({ length: mode === "concurrent" ? 8 : 1 }, () => agent.submitAnalysis(input)),
			);
			observation.submissions = ids.length;
			submitted = ids[0].taskId;
			assert(ids.every((receipt) => receipt.taskId === submitted));
		}
		const stored = await agent.lookupAnalysis(request.ownerId, request.analysisId);
		assert(stored, "No durable request mapping");
		if (submitted !== undefined) assert.equal(stored.taskId, submitted);
		observation.before = stored;
		if (event === "created") freeze();
		agent.harness.resume();
		await agent.harness.waitForTask(stored.taskId, context);
	},
	{
		observe: (kind) => observation.lifecycle.push(kind),
		onTrace(trace) {
			observation.trace.push(trace);
			if (trace.kind === event && trace.phase === phase) freeze();
		},
	},
);

// Even when waitForTask resolves first, close joins the phase before any acknowledgement reaches the parent.
process.send({ kind: "finished", observation } satisfies Message);
