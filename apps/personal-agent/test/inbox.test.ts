// Assert storage publications and authorized reads on both sides of a real Durable reopen.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { CommitPublication } from "@earendil-works/pi-durable";
import { breaking, finish, isolated, localHost, published, subscribe } from "../scripts/proactive-fixtures.ts";
import { demoRequest, freezeGithubInput, freezeInput } from "../src/analysis/snapshots.ts";
import { AnalysisRecords } from "../src/analysis/task.ts";
import { Inbox } from "../src/inbox/decision.ts";
import { formatNotification } from "../src/inbox/notifications.ts";
import { withAgent } from "../src/runtime/startup.ts";

for (const [release, kind, impact] of [
	["legacy-2", "notify", "affected"],
	["symbol", "review", "uncertain"],
] as const) {
	test(`${kind}: decision, report, inbox and successful terminal state share a storage sequence`, async () => {
		await isolated(async (dir) => {
			const { options, clock, items } = localHost();
			const commits: CommitPublication[] = [];
			const result = await withAgent(
				dir,
				async (host) => {
					host.harness.observeCommits({ advance: (publication) => commits.push(publication), end: () => {} });
					const sub = await subscribe(host);
					items.push(published(clock.now, release));
					await host.scheduler.tick();
					const [row] = await finish(host, sub);
					assert.equal(row.impact, impact);
					assert.equal(row.decision?.kind, kind);
					return row;
				},
				options,
			);
			const inbox = commits.filter((p) =>
				p.changes.some((c) => c.type === "document" && c.record.kind === Inbox.definition.kind),
			);
			assert.equal(inbox.length, 1);
			const { changes } = inbox[0];
			assert(
				changes.some(
					(c) =>
						c.type === "task" &&
						c.value.id === result.taskId &&
						c.value.state.status === "terminal" &&
						c.value.state.outcome.status === "completed",
				),
			);
			const record = changes.find((c) => c.type === "document" && c.record.kind === AnalysisRecords.definition.kind);
			assert(record?.type === "document" && record.kind === "change");
			assert.deepEqual(record.value.decision, result.decision);
			assert.partialDeepStrictEqual(record.value.report, { reportId: result.reportId });

			await withAgent(
				dir,
				async (host) => {
					const [report] = await host.inbox.history("demo");
					assert.deepEqual(report.decision, result.decision);
					assert.equal(report.trigger.releaseId, items[0].id);
					assert.equal(report.reportId, result.reportId);
					const notifications = await host.inbox.list("demo");
					const pending = await host.inbox.pending("demo");
					if (kind === "notify") {
						assert.equal(notifications.length, 1);
						assert.deepEqual(pending, []);
						const [notice] = notifications;
						assert.equal(notice.evidenceSnippet, items[0].body);
						assert.equal(notice.releaseUrl, items[0].html_url);
						assert.equal(notice.ruleVersion, 1);
						assert.equal(notice.skillVersion, report.skillVersion);
						assert.deepEqual(notice.rule, report.trigger.rule);
						assert.match(
							formatNotification(notice),
							/src\/index\.ts:1[\s\S]*parse as parseLegacy[\s\S]*example-sdk\/legacy/,
						);
					} else {
						assert.deepEqual(notifications, []);
						assert.equal(pending.length, 1);
						assert.equal(pending[0].reason, "missing_import_path");
						assert.equal(pending[0].evidenceSnippet, items[0].body);
						assert.equal(pending[0].releaseUrl, items[0].html_url);
						assert.equal(pending[0].reportId, report.reportId);
					}
				},
				options,
			);
		});
	});
}

for (const issue of ["missing", "mismatched"] as const) {
	test(`a ${issue} subscription binding on restart cannot silently produce a manual report`, async () => {
		await isolated(async (dir) => {
			const { options, items, clock, calls } = localHost("match");
			const task = await withAgent(
				dir,
				async (host) => {
					await subscribe(host);
					items.push(published(clock.now));
					const [check] = await host.scheduler.tick();
					const [event] = check.created;
					// Simulate loss of the binding while keeping the original queued task and its execution policy.
					await host.harness.commit(async (tx) => {
						const record = await tx.doc(AnalysisRecords, String(event.taskId), null);
						assert(record.trigger);
						if (issue === "missing") delete record.trigger;
						else record.trigger.releaseId++;
					}, context);
					return event;
				},
				options,
			);
			await withAgent(
				dir,
				async (host) => {
					await host.harness.waitForTask(task.taskId, context);
					const record = await host.lookupAnalysis("demo", task.analysisId);
					assert.equal(record?.state.outcome?.status, "failed");
					assert.equal(record.state.outcome.error.message, "missing_subscription_trigger");
					assert.equal(record.report, undefined);
					assert.deepEqual(record.evidence, []);
					assert.equal(calls.model, 0);
					assert.equal(await host.harness.snapshot(Inbox, "demo", context), undefined);
				},
				options,
			);
		});
	});
}

for (const boundary of ["report_drafted", "inbox_drafted"] as const) {
	test(`revoking permission at ${boundary} rolls back every final draft`, async () => {
		await isolated(async (dir) => {
			const { options, items, clock } = localHost("match");
			let allowed = true;
			options.tools = { ...options.tools, allowTool: (_scope, name) => name !== "find_symbol_usage" || allowed };
			options.onTrace = (event) => {
				if (event.kind === boundary) allowed = false;
			};
			await withAgent(
				dir,
				async (host) => {
					const sub = await subscribe(host);
					items.push(published(clock.now));
					const [check] = await host.scheduler.tick();
					const [task] = check.created;
					await host.harness.waitForTask(task.taskId, context);
					assert(!allowed);
					const record = await host.lookupAnalysis(sub.ownerId, task.analysisId);
					assert.equal(record?.state.outcome?.status, "failed");
					assert.partialDeepStrictEqual(record.state.outcome.error.detail, {
						phase: "finalize",
						code: "scope_denied",
					});
					assert.equal(record.report, undefined);
					assert.equal(record.decision, undefined);
					assert.equal(record.journal?.attempts.length, 2);
				},
				options,
			);
			allowed = true;
			await withAgent(
				dir,
				async (host) => {
					assert.equal(await host.harness.snapshot(Inbox, "demo", context), undefined);
					assert.deepEqual(await host.inbox.history("demo"), []);
				},
				options,
			);
		});
	});
}

test("owner, snapshot, repository and tool grants apply to list, detail, reports, unread count and updates", async () => {
	await isolated(async (dir) => {
		const { options, items, clock } = localHost();
		let denied = "";
		options.tools = {
			authorize: (scope) => scope.projectSnapshotRef !== denied,
			allowRepository: (_scope, repo) => denied !== repo,
			allowTool: (_scope, name) => denied !== name,
		};
		const notice = await withAgent(
			dir,
			async (host) => {
				const sub = await subscribe(host);
				items.push(published(clock.now));
				await host.scheduler.tick();
				await finish(host, sub);
				const { inbox } = host;
				const [n] = await inbox.list("demo");
				assert.equal(await inbox.unreadCount("demo"), 1);
				assert.deepEqual(await inbox.get("demo", n.notificationId), n);
				assert.equal((await inbox.report("demo", n.reportId))?.taskId, n.taskId);
				for (const value of [
					"second",
					sub.projectSnapshotRef,
					sub.repository,
					"read_dependency",
					"find_symbol_usage",
					"fetch_release_range",
				]) {
					denied = value;
					const owner = value === "second" ? value : "demo";
					assert.equal(await inbox.markRead(owner, n.notificationId), false);
					assert.deepEqual(await inbox.list(owner), []);
					assert.equal(await inbox.unreadCount(owner), 0);
					assert.deepEqual(await inbox.history(owner), []);
					assert.equal(await inbox.get(owner, n.notificationId), undefined);
					assert.equal(await inbox.report(owner, n.reportId), undefined);
				}
				denied = "";
				assert.equal(await inbox.unreadCount("demo"), 1);
				assert(await inbox.markRead("demo", n.notificationId));
				assert(await inbox.markRead("demo", n.notificationId));
				return n;
			},
			options,
		);
		await withAgent(
			dir,
			async ({ inbox }) => {
				assert.equal(await inbox.unreadCount("demo"), 0);
				assert.deepEqual(await inbox.get("demo", notice.notificationId), { ...notice, read: true });
			},
			options,
		);
	});
});

test("notify only for an eligible change in the triggering release even when the report first cites an older removal", async () => {
	await isolated(async (dir) => {
		const { options, items, clock } = localHost();
		await withAgent(
			dir,
			async (host) => {
				const sub = await subscribe(host, "project-b", "demo", "持续关注 example-sdk");
				assert.deepEqual(sub.rule, { minimumImpact: "high", changeTypes: ["breaking", "removal"] });
				const later = breaking(clock.now);
				items.push(
					published(clock.now),
					{ ...later, body: "Removed `other` from `example-sdk/legacy`." },
					{
						...later,
						id: 220,
						tag_name: "v2.2.0",
						html_url: later.html_url.replace("v2.1.0", "v2.2.0"),
					},
				);
				await host.scheduler.tick();
				const rows = await finish(host, sub);
				assert.deepEqual(
					rows.map((r) => r.impact),
					["affected", "affected", "affected"],
				);
				assert.deepEqual(
					rows.map((r) => r.decision?.reason),
					["rule_matched", "historical_change", "rule_matched"],
				);
				const notices = (await host.inbox.list("demo")).sort((a, b) => a.releaseId - b.releaseId);
				assert.deepEqual(
					notices.map((n) => [n.releaseId, n.changeType]),
					[
						[200, "removal"],
						[220, "breaking"],
					],
				);
				assert.equal(notices[1].releaseUrl, items[2].html_url);
				assert.equal(notices[1].evidenceSnippet, items[2].body);
			},
			options,
		);
	});
});

test("manual analysis never notifies and a rule mismatch remains in subscription history", async () => {
	await isolated(async (dir) => {
		const { options, items, clock } = localHost("match");
		await withAgent(
			dir,
			async (host) => {
				const sub = await subscribe(host, "project-b", "demo", "持续关注 example-sdk，只提醒破坏性变更");
				items.push(published(clock.now));
				await host.scheduler.tick();
				const { taskId } = await host.submitAnalysis(freezeInput(dir, demoRequest("manual")));
				await host.harness.waitForTask(taskId, context);
				const manual = await host.lookupAnalysis("demo", "manual");
				assert.equal(manual?.report?.impact.kind, "affected");
				assert.equal(manual?.decision, undefined);
				const [row] = await finish(host, sub);
				assert.equal(row.impact, "affected");
				assert.equal(row.decision?.reason, "rule_not_matched");
				assert.deepEqual(await host.inbox.list("demo"), []);
				assert.deepEqual(await host.inbox.pending("demo"), []);
				assert.deepEqual(
					(await host.inbox.history("demo")).map((report) => report.reportId),
					[row.reportId],
				);
			},
			options,
		);
	});
});

for (const mode of ["exhaust", "truncate"] as const) {
	test(`${mode}: failed analyses have no report or delivery`, async () => {
		await isolated(async (dir) => {
			const { options, items, clock, calls } = localHost(mode);
			await withAgent(
				dir,
				async (host) => {
					const sub = await subscribe(host);
					items.push(published(clock.now));
					await host.scheduler.tick();
					const [row] = await finish(host, sub);
					assert.equal(row.status, "failed");
					assert.equal(row.reason, mode === "exhaust" ? "model_budget_exhausted" : "output_truncated");
					assert.equal(row.modelAttempts, mode === "exhaust" ? 4 : 1);
					assert.equal(calls.model, row.modelAttempts);
					assert.equal(row.decision, undefined);
					assert.equal(row.reportId, undefined);
					assert.equal(await host.harness.snapshot(Inbox, "demo", context), undefined);
				},
				options,
			);
		});
	});
}

test("a simulated GitHub release with an exact path stays pending even on a complete project", async () => {
	await isolated(async (dir) => {
		const root = join(dir, "example");
		mkdirSync(root);
		writeFileSync(join(root, "package.json"), '{"dependencies":{"yaml":"1.0.0"}}');
		writeFileSync(
			join(root, "package-lock.json"),
			'{"lockfileVersion":3,"packages":{"node_modules/yaml":{"version":"1.0.0"}}}',
		);
		writeFileSync(join(root, "index.ts"), 'import { parse } from "yaml";');
		const { options, clock } = localHost();
		const ownerId = "local",
			projectId = "example";
		const release = {
			...published(clock.now),
			html_url: "https://github.com/eemeli/yaml/releases/tag/v2.0.0",
			body: "Removed `parse` from `yaml`.",
		};
		let requests = 0;
		options.tools = {
			authorize: (scope) => scope.source === "github" && scope.ownerId === ownerId && scope.projectId === projectId,
			githubRequest: async () => {
				requests++;
				return Response.json([release]);
			},
		};
		await withAgent(
			dir,
			async (host) => {
				const { projectSnapshotRef } = freezeGithubInput(
					dir,
					{
						ownerId,
						projectId,
						packageName: "yaml",
						targetVersion: "2.0.0",
						analysisId: "project",
					},
					{ ownerId, projectId, root, kind: "project" },
				);
				const proposal = await host.subscriptions.propose(ownerId, {
					kind: "create",
					projectId,
					packageName: "yaml",
					source: "github",
					projectSnapshotRef,
					intervalMs: 1000,
				});
				const sub = await host.subscriptions.confirm(ownerId, proposal.operationId);
				await host.scheduler.tick();
				const [row] = await finish(host, sub);
				assert.equal(requests, 1);
				assert.equal(row.impact, "uncertain");
				assert.equal(row.decision?.kind, "review");
				assert.deepEqual(await host.inbox.list(ownerId), []);
				assert.equal((await host.inbox.pending(ownerId))[0].releaseUrl, release.html_url);
				const record = await host.lookupAnalysis(ownerId, row.analysisId);
				const usage = record?.evidence.find((e) => e.kind === "find_usage")?.value;
				assert(usage?.complete);
				assert.equal(usage.imports[0].exportName, "parse");
			},
			options,
		);
	});
});
