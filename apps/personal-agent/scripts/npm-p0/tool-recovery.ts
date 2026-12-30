// Counterfactual failures append one synthetic call to the observed successful prefix.
// This module never resolves a live model or supplies responses to the live task.
import assert from "node:assert/strict";
import { fauxToolCall as call, getCurrentTools, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { type ReviewInput, type ReviewState, reviewLocations, startReview } from "../../src/agent/location-review.ts";
import { scriptedModel } from "../../src/agent/model.ts";
import type { ToolContext } from "../../src/tools/protocol.ts";
import { configuration } from "./projects.ts";

export async function simulateRecovery(input: ReviewInput, ctx: ToolContext, previous: ReviewState) {
	const prefix = previous.queries.map((q) => q.query);
	const example = prefix[0];
	assert(example && previous.same && previous.stop === "invalid_tool" && !previous.final);
	const answer = reply(JSON.stringify({ ids: previous.same }));
	const overflow = input.pool.ranked.find(
		(l) => l.kind === "call" && l.members[0] && !prefix.some((q) => q.exportName === l.members[0]),
	);
	assert(overflow);
	const scenarios = [];
	for (const [expected, extra] of [
		["tool_budget_exhausted", call("find_call_usage", { ...example, exportName: overflow.members[0] })],
		["unknown_tool", call("unregistered", example)],
		["invalid_parameters", call("find_call_usage", { ...example, exportName: 5 })],
		["unknown_entry", call("find_call_usage", { ...example, importPath: `${example.packageName}/nonexistent` })],
		["host_override", call("find_call_usage", { ...example, file: "untrusted" })],
	] as const) {
		const state = startReview(ctx, `faux-${expected}`, previous.seal, configuration("faux"));
		const batch = reply([...prefix.map((q) => call("find_call_usage", q)), extra], { stopReason: "toolUse" });
		await reviewLocations(
			input,
			state,
			ctx,
			scriptedModel([
				answer,
				batch,
				({ messages }) => {
					assert.equal(getCurrentTools(messages).length, 0);
					return answer;
				},
			]),
			async () => {},
		);
		assert.deepEqual(state.queries, previous.queries);
		assert.deepEqual(state.final, previous.same);
		assert.equal(state.denied?.length, 1);
		assert.equal(state.denied[0].reason, expected);
		assert.equal(state.denied[0].ordinal, prefix.length + 1);
		scenarios.push({
			injected: expected,
			turns: state.turns,
			denied: state.denied,
			accepted: state.queries.length,
			final: state.final,
		});
	}
	return { mode: "faux", source: previous.runId, prefix, answer: "repeat prior ranking", scenarios };
}
