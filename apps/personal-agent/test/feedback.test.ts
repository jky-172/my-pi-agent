// Use real terminal reports, a local Faux model and independent SQLite sessions for feedback and replay.
import assert from "node:assert/strict";
import { unlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { finish, isolated, localHost, onlyBreaking, published, subscribe } from "../scripts/proactive-fixtures.ts";
import { demoRequest, freezeInput, snapshotPath } from "../src/analysis/snapshots.ts";
import { AnalysisRecords, type ToolPolicy } from "../src/analysis/task.ts";
import { feedback } from "../src/feedback/feedback.ts";
import { type Agent, withAgent } from "../src/runtime/startup.ts";

const correction = {
	requestId: "retry",
	feedbackType: "false_positive",
	userComment: "我们用的是另一个入口。<script>不要执行</script> 以后暂停关注。",
	expectedImpact: "not_found",
	expectedNotification: "skip",
};

async function immediate(agent: Agent, id = "analysis", ownerId = "demo") {
	const input = { ...freezeInput(agent.directory, demoRequest(id, "project-a")), ownerId };
	const { taskId } = await agent.submitAnalysis(input);
	await agent.harness.waitForTask(taskId, context);
	const record = await agent.lookupAnalysis(ownerId, id);
	assert(record?.report);
	return record.report;
}

test("ten retries and a reopen preserve one correction and the original task, budget, preference and notification", async () => {
	await isolated(async (directory) => {
		const { items, options, clock, calls } = localHost("match");
		const policy = options.tools;
		assert(policy);
		const first = await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, policy);
				const sub = await subscribe(agent);
				items.push(published(clock.now));
				await agent.scheduler.tick();
				const [row] = await finish(agent, sub);
				const { reportId, analysisId, taskId } = row;
				assert(reportId);
				const original = await agent.lookupAnalysis("demo", analysisId);
				const inbox = await agent.inbox.list("demo");
				const update = await agent.subscriptions.propose("demo", {
					kind: "update",
					subscriptionId: sub.subscriptionId,
					rule: onlyBreaking,
				});
				const current = await agent.subscriptions.confirm("demo", update.operationId);
				assert.equal(current.ruleVersion, 2);
				const before = calls.model;
				const receipts = await Promise.all(
					Array.from({ length: 10 }, () => api.submit("demo", reportId, correction)),
				);
				const [saved] = receipts;
				assert(saved);
				for (const item of receipts) assert.deepEqual(item, saved);
				assert.deepEqual(saved, {
					feedbackId: saved.feedbackId,
					status: "recorded",
					createdAt: saved.createdAt,
					taskId,
					analysisId,
					reportId,
					projectId: "project-b",
					subscriptionId: sub.subscriptionId,
					releaseId: items[0].id,
					ruleVersion: 1,
					skillVersion: "static-imports-2",
					extractorVersion: "rules-2",
					originalImpact: "affected",
					feedbackType: "false_positive",
					expectedImpact: "not_found",
					expectedNotification: "skip",
					userComment: correction.userComment,
					replay: "complete",
				});
				assert.deepEqual(await api.list("demo", reportId), [saved]);
				assert.deepEqual(await agent.lookupAnalysis("demo", analysisId), original);
				assert.deepEqual(await agent.inbox.list("demo"), inbox);
				assert.deepEqual(await agent.subscriptions.list("demo"), [current]);
				assert.equal(calls.model, before);
				return saved;
			},
			options,
		);
		await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, policy);
				assert.deepEqual(await api.get("demo", first.feedbackId), first);
				assert.deepEqual(await api.submit("demo", first.reportId, correction), first);
				assert.deepEqual(await api.list("demo", first.reportId), [first]);
				assert.deepEqual(await api.redacted("demo", first.feedbackId), {
					feedbackId: first.feedbackId,
					status: "recorded",
					feedbackType: "false_positive",
					originalImpact: "affected",
					expectedImpact: "not_found",
					expectedNotification: "skip",
					skillVersion: "static-imports-2",
					extractorVersion: "rules-2",
					ruleVersion: 1,
					replay: "complete",
				});
			},
			options,
		);
	});
});

test("manual reports accept independent claims even with identical text, but a retry cannot change its payload", async () => {
	await isolated(async (directory) => {
		const tools = { authorize: () => true };
		await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, tools);
				const { reportId } = await immediate(agent, "FAKE_SECRET");
				const second = await immediate(agent, "second");
				const missed = {
					requestId: "miss",
					feedbackType: "false_negative",
					userComment: "漏了入口",
					expectedImpact: "affected",
				};
				const original = { ...missed };
				const pending = api.submit("demo", reportId, missed);
				missed.userComment = "changed";
				const saved = await pending;
				assert(saved);
				assert.match(saved.analysisId, /^[0-9a-f]{16}$/);
				assert.equal(saved.originalImpact, "not_found");
				assert.equal(saved.subscriptionId, undefined);
				assert.equal(saved.userComment, original.userComment);
				assert.equal(saved.replay, "complete");
				for (const change of [
					{ feedbackType: "correct" },
					{ userComment: "changed" },
					{ expectedImpact: "uncertain" },
					{ expectedNotification: "review" },
				])
					await assert.rejects(api.submit("demo", reportId, { ...original, ...change }), {
						code: "request_conflict",
					});
				await assert.rejects(api.submit("demo", second.reportId, original), { code: "request_conflict" });
				const duplicate = await api.submit("demo", reportId, { ...original, requestId: "new" });
				const next = await api.submit("demo", reportId, { ...missed, requestId: "revised" });
				assert(duplicate && next);
				assert.equal(new Set([saved.feedbackId, duplicate.feedbackId, next.feedbackId]).size, 3);
				assert.deepEqual(await api.list("demo", reportId), [saved, duplicate, next]);
				assert.deepEqual(await api.list("demo", second.reportId), []);
			},
			{ tools },
		);
	});
});

test("unknown, pending and failed tasks have no feedback target, and clients cannot forge provenance", async () => {
	await isolated(async (directory) => {
		const tools = { authorize: () => true };
		await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, tools);
				const input = freezeInput(directory, demoRequest("bad"));
				const { taskId } = await agent.submitAnalysis({ ...input, targetVersion: "1.0.0" });
				const pendingId = `report-${taskId}`;
				for (const id of [pendingId, "report-9999", "report-0", "report-1e2", "report-1/../8", "not-a-report"]) {
					assert.equal(await api.submit("demo", id, correction), undefined);
					assert.equal(await api.list("demo", id), undefined);
				}
				const task = await agent.harness.waitForTask(taskId, context);
				assert.equal(task.state.outcome.status, "failed");
				assert.equal(await api.submit("demo", pendingId, correction), undefined);
				const { reportId } = await immediate(agent);
				for (const change of [
					{ ownerId: "second" },
					{ taskId },
					{ skillVersion: "malicious" },
					{ projectSnapshotRef: input.projectSnapshotRef },
					{ requestId: "" },
					{ requestId: "x".repeat(129) },
					{ feedbackType: "learn" },
					{ userComment: "x".repeat(2001) },
					{ expectedImpact: "safe" },
					{ expectedNotification: true },
				])
					await assert.rejects(api.submit("demo", reportId, { ...correction, ...change }), {
						code: "invalid_input",
					});
				assert.deepEqual(await api.list("demo", reportId), []);
				assert.equal(await api.get("demo", "unknown"), undefined);
			},
			{ tools },
		);
	});
});

test("owner, project, repository and current tool grants apply to reads, exports and idempotent submissions", async () => {
	await isolated(async (directory) => {
		let denied = "";
		const tools: ToolPolicy = {
			authorize: () => denied !== "project",
			allowRepository: () => denied !== "repository",
			allowTool: (_scope, name) => denied !== name,
		};
		await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, tools);
				const { reportId } = await immediate(agent);
				const other = await immediate(agent, "analysis", "second");
				const saved = await api.submit("demo", reportId, correction);
				const otherClaim = await api.submit("second", other.reportId, correction);
				assert(saved && otherClaim);
				assert.notEqual(saved.feedbackId, otherClaim.feedbackId);
				for (const item of [
					"second",
					"project",
					"repository",
					"read_dependency",
					"fetch_release_range",
					"find_symbol_usage",
				]) {
					denied = item;
					const ownerId = item === "second" ? item : "demo";
					assert.equal(await api.submit(ownerId, reportId, correction), undefined);
					assert.equal(await api.submit(ownerId, reportId, { ...correction, requestId: "new" }), undefined);
					assert.equal(await api.list(ownerId, reportId), undefined);
					assert.equal(await api.get(ownerId, saved.feedbackId), undefined);
					assert.equal(await api.redacted(ownerId, saved.feedbackId), undefined);
				}
				denied = "";
				assert.deepEqual(await api.list("demo", reportId), [saved]);
			},
			{ tools },
		);
	});
});

test("a grant revoked between report lookup and feedback commit leaves no recorded correction", async () => {
	await isolated(async (directory) => {
		const tools: ToolPolicy = { authorize: () => true };
		await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, tools);
				const { reportId } = await immediate(agent);
				let visible = true;
				let writes = 0;
				agent.harness.observeCommits({
					advance: ({ changes }) => {
						for (const change of changes)
							if (change.type === "document" && change.record.kind === "personal.feedback") writes++;
					},
					end: () => {},
				});
				tools.authorize = () => visible;
				tools.allowTool = (_scope, name) => {
					if (name === "find_symbol_usage")
						queueMicrotask(() => {
							visible = false;
						});
					return true;
				};
				assert.equal(await api.submit("demo", reportId, correction), undefined);
				assert.equal(visible, false);
				assert.equal(writes, 0);
				delete tools.allowTool;
				visible = true;
				assert.deepEqual(await api.list("demo", reportId), []);
			},
			{ tools },
		);
	});
});

test("an uncertain finding can have fully available evidence without becoming a confirmed finding", async () => {
	await isolated(async (directory) => {
		const { options, items, clock } = localHost();
		const tools = options.tools;
		assert(tools);
		await withAgent(
			directory,
			async (agent) => {
				const api = feedback(agent.harness, directory, tools);
				const sub = await subscribe(agent);
				items.push(published(clock.now, "symbol"));
				await agent.scheduler.tick();
				await finish(agent, sub);
				const [review] = await agent.inbox.pending("demo");
				const item = await api.submit("demo", review.reportId, {
					requestId: "weak",
					feedbackType: "evidence",
					userComment: "",
					expectedNotification: "review",
				});
				assert.equal(item?.originalImpact, "uncertain");
				assert.equal(item.replay, "complete");
				assert.deepEqual(await agent.inbox.pending("demo"), [review]);
				assert.deepEqual(await agent.inbox.list("demo"), []);
			},
			options,
		);
	});
});

for (const missing of ["project", "release", "evidence"] as const) {
	test(`a missing or corrupt ${missing} keeps the recorded claim and explicitly prevents full replay`, async () => {
		await isolated(async (directory) => {
			const tools = { authorize: () => true };
			await withAgent(
				directory,
				async (agent) => {
					const api = feedback(agent.harness, directory, tools);
					const report = await immediate(agent);
					const saved = await api.submit("demo", report.reportId, correction);
					assert(saved);
					assert.equal(saved.replay, "complete");
					if (missing === "project") unlinkSync(snapshotPath(directory, report.projectSnapshotRef));
					if (missing === "release") writeFileSync(snapshotPath(directory, report.releaseSnapshotRefs[0]), "{}");
					if (missing === "evidence")
						await agent.harness.commit(async (tx) => {
							const record = await tx.doc(AnalysisRecords, String(report.taskId), null);
							record.evidence.splice(3, 1);
						}, context);
					const unavailable = { ...saved, replay: "replay_missing" };
					assert.deepEqual(await api.get("demo", saved.feedbackId), unavailable);
					assert.deepEqual(await api.submit("demo", report.reportId, correction), unavailable);
					assert.deepEqual(await api.list("demo", report.reportId), [unavailable]);
				},
				{ tools },
			);
		});
	});
}
