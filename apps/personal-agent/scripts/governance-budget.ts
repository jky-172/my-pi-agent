// Race the same transaction callback used by the Agent. A paused task keeps the scheduler out of the probe.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { newJournal, reportedUsage } from "../src/agent/analysis-agent.ts";
import { type Attempt, publishJournal, settleAttempt, tokenTotals } from "../src/agent/budget.ts";
import { settings } from "../src/agent/model.ts";
import { taskContext } from "../src/analysis/execution.ts";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { AnalysisRecords } from "../src/analysis/task.ts";
import { withAgent } from "../src/runtime/startup.ts";

export async function budgetCompetition() {
	const directory = await mkdtemp(join(tmpdir(), "pi-competition-"));
	try {
		return await withAgent(directory, async (host) => {
			const config = settings("faux", "discover", {});
			const input = { ...freezeInput(directory, demoRequest("competition")), agent: config };
			const { taskId } = await host.submitAnalysis(input);
			const key = String(taskId);
			const journal = newJournal(taskContext(directory, input, {}));
			const executionId = randomUUID();
			function reservation(number: number): Attempt {
				return {
					number,
					executionId,
					attemptId: randomUUID(),
					run: 1,
					startedAt: new Date().toISOString(),
					status: "reserved",
					delivery: "unknown",
					settlement: "reserved",
					inputBytes: 0,
					injected: {
						locks: 0,
						releases: 0,
						queries: 0,
						truncated: false,
						omitted: 0,
						usagePreviewLimited: false,
					},
				};
			}
			const read = async () => {
				const record = await host.harness.snapshot(AnalysisRecords, key, context);
				assert(record?.journal);
				return structuredClone(record.journal);
			};
			const publish = (proposal: typeof journal, point: "agent_start" | "reserved" | "settled") =>
				host.harness.commit(async (tx) => {
					const record = await tx.doc(AnalysisRecords, key, null);
					publishJournal(record, config, proposal, point);
				}, context);
			await publish(journal, "agent_start");
			const reserveMs: number[] = [],
				settleMs: number[] = [];
			// Synthetic wire frames exercise the parser and idempotence. These counts are never billed or used as Faux usage.
			const usage = reportedUsage({
				usage: {
					prompt_tokens: 100,
					completion_tokens: 20,
					total_tokens: 120,
					prompt_tokens_details: { cached_tokens: 8 },
					completion_tokens_details: { reasoning_tokens: 5 },
				},
			});
			assert(usage);
			for (let n = 1; n < config.maxModelAttempts; n++) {
				const proposal = await read();
				proposal.attempts.push(reservation(n));
				const start = performance.now();
				await publish(proposal, "reserved");
				reserveMs.push(performance.now() - start);
				const result = await read();
				result.attempts[n - 1] = {
					...result.attempts[n - 1],
					status: "stop",
					delivery: "sent",
					settlement: "settled",
					usage,
				};
				const end = performance.now();
				await publish(result, "settled");
				settleMs.push(performance.now() - end);
			}
			const initial = await read();
			const competitors = 10;
			const results = await Promise.allSettled(
				Array.from({ length: competitors }, () => {
					const proposal = structuredClone(initial);
					proposal.attempts.push(reservation(config.maxModelAttempts));
					return publish(proposal, "reserved");
				}),
			);
			const winners = results.filter((r) => r.status === "fulfilled").length;
			for (const result of results)
				if (result.status === "rejected") assert.equal(result.reason.message, "model_budget_exhausted");
			assert.equal(winners, 1);
			const after = await read();
			assert.equal(after.attempts.length, config.maxModelAttempts);
			assert.equal(after.attempts.filter((a) => a.settlement === "reserved").length, 1);
			const original = after.attempts[0];
			const replay = (a: Attempt) =>
				host.harness.commit(async (tx) => {
					const current = (await tx.doc(AnalysisRecords, key, null)).journal;
					assert(current);
					settleAttempt(current, a);
				}, context);
			let replayed = 0;
			for (let i = 0; i < 3; i++) {
				await replay(original);
				replayed++;
			}
			await assert.rejects(
				replay({ ...original, usage: { ...usage, total: 121, output: 21 } }),
				/settlement_conflict/,
			);
			await assert.rejects(replay({ ...original, attemptId: randomUUID() }), /invalid_settlement/);
			const final = await read();
			assert.deepEqual(final, after);
			assert.deepEqual(tokenTotals(final.attempts), { known: 3, missing: 1, input: 300, output: 60, total: 360 });
			return {
				competitors,
				winners,
				rejected: competitors - winners,
				used: final.attempts.length,
				remaining: config.maxModelAttempts - final.attempts.length,
				replayed,
				reserveMs,
				settleMs,
			};
		});
	} finally {
		await rm(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

if (import.meta.main) console.log(JSON.stringify(await budgetCompetition(), null, 2));
