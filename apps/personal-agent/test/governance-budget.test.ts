import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage as answer, fauxToolCall as call } from "@earendil-works/pi-ai";
import { budgetCompetition } from "../scripts/governance-budget.ts";
import { newJournal, reportedUsage, runAnalysisAgent } from "../src/agent/analysis-agent.ts";
import { tokenTotals } from "../src/agent/budget.ts";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { toolContext } from "./tool-context.ts";

test("B/G: ten concurrent Durable commits win exactly one slot, replay and conflicts cannot rewrite usage", async () => {
	const result = await budgetCompetition();
	assert.equal(result.rejected, 9);
	assert.equal(result.remaining, 0);
});
test("a failed pre-send commit stops the stream before even the Faux factory", async (t) => {
	const ctx = toolContext(t);
	let sent = 0;
	await assert.rejects(
		runAnalysisAgent({
			context: ctx,
			source: { kind: "offline", refs: [] },
			config: settings("faux", "discover", {}),
			journal: newJournal(ctx),
			runtime: scriptedModel([
				() => {
					sent++;
					return answer("unreachable");
				},
			]),
			async persist(point) {
				if (point === "reserved") throw new Error("commit_failed");
			},
		}),
		/commit_failed/,
	);
	assert.equal(sent, 0);
});
test("C: preflight denies three of five and the real Agent pairs each result with its requested ID", async (t) => {
	const ctx = toolContext(t);
	const journal = newJournal(ctx);
	const runtime = scriptedModel([
		answer(
			Array.from({ length: 5 }, (_, i) =>
				call("find_symbol_usage", { packageName: "example-sdk", exportName: `parse${i}` }),
			),
			{ stopReason: "toolUse" },
		),
	]);
	await runAnalysisAgent({
		context: ctx,
		source: { kind: "offline", refs: [] },
		config: settings("faux", "discover", { PA_MAX_TOOLS: "2" }),
		journal,
		runtime,
		async persist() {},
	});
	assert.deepEqual(
		journal.calls.map((c) => c.source),
		["executed", "executed"],
	);
	assert.equal(journal.denied.length, 3);
	assert(journal.denied.every((c) => c.reason === "tool_budget_exhausted"));
	assert([...journal.calls, ...journal.denied].every((c) => c.returned));
	assert.equal(journal.facts.queries.length, 2);
});
test("task deadline includes time offline and a duplicate submission cannot extend it", async (t) => {
	const { directory } = toolContext(t);
	const input = {
		...freezeInput(directory, demoRequest("expired")),
		agent: settings("faux", "discover", { PA_TASK_TIMEOUT_MS: "20" }),
	};
	const first = await withAgent(directory, async (host) => {
		await host.submitAnalysis(input);
		return host.lookupAnalysis("demo", "expired");
	});
	await sleep(30);
	let sent = 0;
	await withAgent(
		directory,
		async (host) => {
			const { taskId } = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			const result = await host.lookupAnalysis("demo", "expired");
			assert.equal(result?.execution?.deadline, first?.execution?.deadline);
			assert.equal(result?.state.outcome?.status, "failed");
			assert.equal(result.state.outcome.error.message, "task_timeout");
			assert.equal(sent, 0);
		},
		{
			tools: {
				resolveModel: () => {
					sent++;
					return scriptedModel([]);
				},
			},
		},
	);
});

test("task deadline reaches the in-flight provider and retains its unknown attempt", async (t) => {
	const { directory } = toolContext(t);
	const input = {
		...freezeInput(directory, demoRequest("slow")),
		agent: settings("faux", "discover", { PA_TASK_TIMEOUT_MS: "600" }),
	};
	let stopped = false;
	const result = await withAgent(
		directory,
		async (host) => {
			const { taskId } = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(taskId, context);
			return host.lookupAnalysis("demo", "slow");
		},
		{
			tools: {
				resolveModel: () =>
					scriptedModel([
						async (_, options) => {
							await new Promise<void>((resolve) =>
								options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
							);
							stopped = true;
							return answer("late");
						},
					]),
			},
		},
	);
	assert(stopped);
	assert.equal(result?.journal?.stop, "task_timeout");
	assert.equal(result.journal.attempts[0].settlement, "unknown");
	assert.equal(tokenTotals(result.journal.attempts).total, null);
});
test("deadline crossed during reservation prevents delivery before the timer can run", async (t) => {
	const ctx = toolContext(t);
	const journal = newJournal(ctx);
	let sent = 0;
	await runAnalysisAgent({
		context: ctx,
		journal,
		source: { kind: "offline", refs: [] },
		config: settings("faux", "discover", {}),
		runtime: scriptedModel([
			() => {
				sent++;
				return answer("late");
			},
		]),
		async persist(point) {
			if (point === "reserved") ctx.deadline = Date.now();
		},
	});
	assert.equal(sent, 0);
	assert.equal(journal.stop, "task_timeout");
	assert.equal(journal.attempts[0].delivery, "not_sent");
	assert.equal(journal.attempts[0].settlement, "settled");
});

test("unknown usage remains absent and detail counters are not added twice", () => {
	assert.equal(reportedUsage({ usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }), undefined);
	assert.equal(reportedUsage({ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 1 } }), undefined);
	assert.deepEqual(
		reportedUsage({
			usage: {
				prompt_tokens: 10,
				completion_tokens: 5,
				total_tokens: 15,
				prompt_tokens_details: { cached_tokens: 3 },
				completion_tokens_details: { reasoning_tokens: 1 },
			},
		}),
		{ input: 10, output: 5, total: 15, cachedInput: 3, reasoning: 1 },
	);
});
