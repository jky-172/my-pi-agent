// Exercise the public view on a real Harness, including data absent from the subscription inbox.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { isolated, localHost, published, subscribe } from "../scripts/proactive-fixtures.ts";
import { demoRequest, freezeInput, snapshotPath } from "../src/analysis/snapshots.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { tasks } from "../src/web/tasks.ts";

for (const project of ["project-a", "project-b"]) {
	test(`immediate Faux report and telemetry distinguish the exact import in ${project}`, async () => {
		await isolated(async (directory) => {
			const { options, items, clock } = localHost("match");
			items.push(published(clock.now));
			const policy = options.tools;
			assert(policy);
			await withAgent(
				directory,
				async (agent) => {
					const input = {
						...freezeInput(directory, demoRequest("instant", project)),
						agent: options.scheduler?.model,
					};
					const view = tasks(agent, policy, "demo");
					const { taskId } = await agent.submitAnalysis(input);
					assert.partialDeepStrictEqual(await view.get(taskId), {
						status: "pending",
						terminal: false,
						checkpoint: "read_dependency",
					});
					assert.equal(await view.report(`report-${taskId}`), undefined);
					await agent.harness.waitForTask(taskId, context);
					const summary = await view.get(taskId);
					assert(summary?.reportId);
					assert.equal(summary.status, "completed");
					assert.equal(summary.terminal, true);
					assert.deepEqual(await view.list(), [summary]);
					assert.deepEqual(await agent.inbox.history("demo"), []);
					const report = await view.report(summary.reportId);
					assert(report);
					const match = project === "project-b";
					assert.equal(report.impact, match ? "affected" : "not_found");
					assert.equal(report.coverage.scan, "complete");
					assert.equal(report.coverage.candidates?.outcome, "candidates");
					assert.partialDeepStrictEqual(report.releases[0], {
						releaseId: 200,
						version: "2.0.0",
						excerpt: items[0].body,
						releaseUrl: items[0].html_url,
						changes: [
							{
								evidenceLevel: "path_verified",
								importPath: "example-sdk/legacy",
								exportName: "parse",
								evidenceSnippet: items[0].body,
							},
						],
					});
					assert.deepEqual(report.locations, [
						{
							kind: match ? "match" : "different_path",
							file: "src/index.ts",
							line: 1,
							column: 10,
							exportName: "parse",
							localName: match ? "parseLegacy" : "parse",
							importPath: match ? "example-sdk/legacy" : "example-sdk",
							snippet: match
								? 'import { parse as parseLegacy } from "example-sdk/legacy";'
								: 'import { parse } from "example-sdk";',
						},
					]);
					const trace = await view.trace(taskId);
					assert(trace);
					assert.deepEqual(
						trace.phases.map((p) => p.phase),
						["read_dependency", "load_releases", "agent_analysis", "assess_impact", "finalize"],
					);
					assert.partialDeepStrictEqual(trace.budget, {
						attempts: 2,
						remaining: 2,
						executed: 3,
						tokens: { total: null, missing: 2 },
					});
					assert.doesNotMatch(
						JSON.stringify([summary, report, trace]),
						/ownerId|snapshotRef|projectSnapshotRef|allowTool|journal|evidenceRefs|inputBytes|console\.log|injected/,
					);
					assert.equal(await view.report("report-01"), undefined);
				},
				options,
			);
		});
	});
}

test("all four views recheck the current owner, repository, project, and tool grants", async () => {
	await isolated(async (directory) => {
		const { options, clock, items } = localHost("match");
		const policy = options.tools;
		assert(policy);
		items.push(published(clock.now));
		await withAgent(
			directory,
			async (agent) => {
				const input = { ...freezeInput(directory, demoRequest("private")), agent: options.scheduler?.model };
				const { taskId } = await agent.submitAnalysis(input);
				await agent.harness.waitForTask(taskId, context);
				const view = tasks(agent, policy, "demo");
				const reportId = (await view.get(taskId))?.reportId;
				assert(reportId && (await view.trace(taskId)));
				let denied = "";
				policy.allowTool = (_, name) => name !== denied;
				policy.allowRepository = (_, repo) => repo !== denied;
				policy.authorize = (s) => s.projectSnapshotRef !== denied;
				for (const restriction of [
					"second",
					input.projectSnapshotRef,
					"synthetic/example-sdk",
					"read_dependency",
					"fetch_release_range",
					"find_symbol_usage",
				]) {
					denied = restriction;
					const limited = tasks(agent, policy, restriction === "second" ? "second" : "demo");
					assert.deepEqual(await limited.list(), []);
					assert.equal(await limited.get(taskId), undefined);
					assert.equal(await limited.trace(taskId), undefined);
					assert.equal(await limited.report(reportId), undefined);
				}
				denied = "";
				assert.equal((await view.report(reportId))?.impact, "affected");
			},
			options,
		);
	});
});

test("a rule report keeps its frozen decision after a rule change and its references after loss of snapshots", async () => {
	await isolated(async (directory) => {
		const { options, clock, items } = localHost();
		const policy = options.tools;
		assert(policy);
		await withAgent(
			directory,
			async (agent) => {
				const sub = await subscribe(agent);
				items.push(published(clock.now));
				const [scan] = await agent.scheduler.tick();
				const [{ taskId, analysisId }] = scan.created;
				await agent.harness.waitForTask(taskId, context);
				const operation = await agent.subscriptions.propose("demo", {
					kind: "update",
					subscriptionId: sub.subscriptionId,
					rule: { minimumImpact: "high", changeTypes: ["breaking"] },
				});
				assert.equal((await agent.subscriptions.confirm("demo", operation.operationId)).ruleVersion, 2);
				const view = tasks(agent, policy, "demo");
				const summary = await view.get(taskId);
				assert(summary?.reportId);
				const before = await view.report(summary.reportId);
				assert(before);
				assert.deepEqual(before.rule, sub.rule);
				assert.equal(before.ruleVersion, 1);
				assert.equal(before.decision?.kind, "notify");
				const trace = await view.trace(taskId);
				assert(trace);
				assert.equal(trace.budget, undefined);
				assert.equal(trace.observedRuleTools, 3);
				const original = await agent.lookupAnalysis("demo", analysisId);
				assert(original?.report);
				for (const ref of [original.input.projectSnapshotRef, ...original.input.releaseSnapshotRefs])
					writeFileSync(snapshotPath(directory, ref), "{}");
				const after = await view.report(summary.reportId);
				assert(after);
				assert(after.coverage.gaps.includes("snapshot_invalid"));
				assert.equal(after.locations[0].snippet, undefined);
				assert.equal(after.releases[0].excerpt, undefined);
				assert.equal(after.releases[0].changes[0].evidenceSnippet, items[0].body);
				assert.deepEqual((await agent.lookupAnalysis("demo", analysisId))?.report, original.report);
			},
			options,
		);
	});
});

test("uncertain is a completed analysis, a failed task has no report", async () => {
	await isolated(async (directory) => {
		const { options, clock, items } = localHost("truncate");
		const policy = options.tools;
		assert(policy);
		items.push(published(clock.now));
		await withAgent(
			directory,
			async (agent) => {
				const { taskId } = await agent.submitAnalysis(
					freezeInput(directory, {
						...demoRequest("weak"),
						targetVersion: "1.1.0",
						releaseIds: ["symbol"],
					}),
				);
				const failed = await agent.submitAnalysis({
					...freezeInput(directory, demoRequest("failed")),
					agent: options.scheduler?.model,
				});
				await agent.harness.waitForTask(taskId, context);
				await agent.harness.waitForTask(failed.taskId, context);
				const view = tasks(agent, policy, "demo");
				const [failure, weak] = await view.list();
				assert.equal(failure.status, "failed");
				assert.equal(failure.reason, "output_truncated");
				assert.equal(failure.impact, undefined);
				assert.equal(failure.reportId, undefined);
				assert.equal(await view.report(`report-${failed.taskId}`), undefined);
				assert.equal(weak.status, "completed");
				assert.equal(weak.impact, "uncertain");
				assert(weak.reportId);
				assert.equal((await view.report(weak.reportId))?.locations[0].kind, "candidate");
			},
			options,
		);
	});
});

test("unavailable telemetry leaves the committed report intact without a synthetic zero tool count", async () => {
	await isolated(async (directory) => {
		const { options, clock, items } = localHost();
		const policy = options.tools;
		assert(policy);
		mkdirSync(join(directory, "trace.sqlite"));
		await withAgent(
			directory,
			async (agent) => {
				await subscribe(agent);
				items.push(published(clock.now));
				const [scan] = await agent.scheduler.tick();
				const [{ taskId }] = scan.created;
				await agent.harness.waitForTask(taskId, context);
				const view = tasks(agent, policy, "demo");
				const trace = await view.trace(taskId);
				assert.equal(trace?.observation, "unavailable");
				assert.deepEqual(trace.phases, []);
				assert.equal(trace.observedRuleTools, null);
				assert.equal(trace.budget, undefined);
				assert.equal((await view.report(`report-${taskId}`))?.impact, "affected");
			},
			options,
		);
	});
});
