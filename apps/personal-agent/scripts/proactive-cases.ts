// A–H and J run on fresh guarded databases. Each expected outcome is separate from the release feed.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { formatNotification } from "../src/inbox/notifications.ts";
import { type Agent, runService, withAgent } from "../src/runtime/startup.ts";
import type { CheckTrace } from "../src/scheduler/scheduler.ts";
import { parsePersonalIntent } from "../src/subscriptions/intent.ts";
import type { Subscription } from "../src/subscriptions/subscription.ts";
import {
	breaking,
	finish,
	isolated,
	localHost,
	mappings,
	onlyBreaking,
	published,
	subscribe,
} from "./proactive-fixtures.ts";

type Expected = "notify" | "skip" | "review" | "failed";

// Count visible records independently of the task's own declared decision.
async function check(host: Agent, sub: Subscription, expected: [number, Expected][]) {
	const results = await finish(host, sub);
	const notices = await host.inbox.list(sub.ownerId);
	const pending = await host.inbox.pending(sub.ownerId);
	const history = await host.inbox.history(sub.ownerId);
	const matches = (item: { subscriptionId: string }) => item.subscriptionId === sub.subscriptionId;
	assert.deepEqual(
		results.map((item) => item.releaseId),
		expected.map(([id]) => id),
	);
	assert.equal(notices.filter(matches).length, expected.filter(([, decision]) => decision === "notify").length);
	assert.equal(pending.filter(matches).length, expected.filter(([, decision]) => decision === "review").length);
	assert.equal(
		history.filter((r) => matches(r.trigger)).length,
		expected.filter(([, decision]) => decision !== "failed").length,
	);
	return results.map((item, i) => {
		const [, decision] = expected[i];
		const notifications = notices.filter((n) => matches(n) && n.releaseId === item.releaseId);
		const review = pending.filter((n) => matches(n) && n.releaseId === item.releaseId);
		const reports = history.filter((r) => r.taskId === item.taskId);
		assert.equal(item.status, decision === "failed" ? "failed" : "completed");
		assert.equal(item.decision?.kind ?? item.status, decision);
		assert.equal(reports.length, Number(decision !== "failed"));
		assert.equal(reports[0]?.reportId, item.reportId);
		assert.equal(notifications.length, Number(decision === "notify"));
		assert.equal(review.length, Number(decision === "review"));
		for (const entry of [...notifications, ...review]) {
			assert.equal(entry.reportId, item.reportId);
			assert.equal(entry.taskId, item.taskId);
			assert.equal(entry.ruleVersion, item.ruleVersion);
		}
		return {
			...item,
			expected: decision,
			notifications: notifications.length,
			pending: review.length,
			reports: reports.length,
		};
	});
}

export async function persistence(directory: string) {
	const { options } = localHost();
	const initial = await withAgent(
		directory,
		async (host) => {
			const sub = await subscribe(host);
			const another = await subscribe(host, "project-a");
			const second = await subscribe(host, "project-b", "second");
			const update = await host.subscriptions.propose(sub.ownerId, {
				kind: "update",
				subscriptionId: sub.subscriptionId,
				rule: onlyBreaking,
			});
			assert.deepEqual(update.before?.rule, sub.rule);
			assert.equal(parsePersonalIntent("这次详细解释一下").kind, "temporary");
			assert.deepEqual(await host.subscriptions.get(sub.ownerId, sub.subscriptionId), sub);
			const changed = await host.subscriptions.confirm(sub.ownerId, update.operationId);
			assert.equal(changed.ruleVersion, 2);
			assert.deepEqual(changed.rule, onlyBreaking);
			return [changed, another, second];
		},
		options,
	);
	return withAgent(
		directory,
		async (host) => {
			const restored = [];
			for (const original of initial) {
				const sub = await host.subscriptions.get(original.ownerId, original.subscriptionId);
				assert.deepEqual(sub, original);
				restored.push(sub);
			}
			const [one, otherProject, otherOwner] = restored;
			const isolation = {
				otherProject: otherProject.ruleVersion === 1 && otherProject.rule.changeTypes[0] === "removal",
				otherOwner: otherOwner.ruleVersion === 1 && otherOwner.rule.changeTypes[0] === "removal",
				foreignReadDenied: !(await host.subscriptions.get("second", one.subscriptionId)),
			};
			assert(Object.values(isolation).every(Boolean));
			return { initial, restored, isolation };
		},
		options,
	);
}

export async function detached(directory: string) {
	const { options, items } = localHost();
	const completed = Promise.withResolvers<void>();
	const checks: CheckTrace[] = [];
	let admittedAt = 0;
	let completedAt = 0;
	const rows: Awaited<ReturnType<typeof check>> = [];
	let message = "";
	const timeout = setTimeout(() => completed.reject(new Error("offline execution timed out")), 15000);
	try {
		await runService(
			directory,
			async (host) => {
				host.harness.observeCommits({
					advance(p) {
						if (p.changes.some((c) => c.type === "document" && c.record.kind === "personal.subscription-events"))
							admittedAt = Date.now();
					},
					end() {},
				});
				const sub = await subscribe(host);
				// Only the upstream changes. No tick(), waitForTask(), polling or new client request wakes the service.
				items.push(published(Date.now()));
				await completed.promise;
				const [notice] = await host.inbox.list(sub.ownerId);
				assert(notice);
				message = formatNotification(notice);
				rows.push(...(await check(host, sub, [[200, "notify"]])));
			},
			{
				...options,
				scheduler: { ...options.scheduler, now: Date.now, pollMs: 20, onCheck: (event) => checks.push(event) },
				onTrace(event) {
					if (event.kind === "committed" && event.phase === "finalize") {
						completedAt = Date.now();
						completed.resolve();
					}
					if (event.kind === "failed") completed.reject(new Error(event.error));
				},
			},
		);
	} finally {
		clearTimeout(timeout);
	}
	const scan = checks.find((c) => c.created.length);
	assert(scan && admittedAt >= scan.scheduledAt && completedAt >= admittedAt);
	return {
		rows,
		message,
		scan,
		admittedAt,
		completedAt,
		scheduleMs: admittedAt - scan.scheduledAt,
		executionMs: completedAt - admittedAt,
	};
}

export async function personalization(directory: string) {
	const { options, items, clock } = localHost();
	return withAgent(
		directory,
		async (host) => {
			const user = await subscribe(host);
			const second = await subscribe(
				host,
				"project-b",
				"second",
				"持续关注 example-sdk，以后只提醒高影响的破坏性变更",
			);
			assert.deepEqual(second.rule, onlyBreaking);
			items.push(published(clock.now));
			const scans = await host.scheduler.tick();
			const rows = [
				...(await check(host, user, [[200, "notify"]])),
				...(await check(host, second, [[200, "skip"]])),
			];
			assert(rows.every((row) => row.impact === "affected"));
			const [one] = await host.inbox.history(user.ownerId);
			const [two] = await host.inbox.history(second.ownerId);
			assert.equal(one.projectSnapshotRef, two.projectSnapshotRef);
			assert.deepEqual(one.impact, two.impact);
			return { rows, scans, rules: [user.rule, second.rule] };
		},
		options,
	);
}

export async function duplicates(directory: string) {
	const { options, items, clock, calls } = localHost("match");
	return withAgent(
		directory,
		async (host) => {
			const sub = await subscribe(host);
			items.push(published(clock.now));
			const scans = [];
			let first: Awaited<ReturnType<Agent["lookupAnalysis"]>>;
			for (let i = 0; i < 10; i++) {
				clock.now += sub.intervalMs;
				const [scan] = await host.scheduler.tick();
				assert.equal(scan.kind, "checked");
				scans.push(scan);
				assert.equal(scan.created.length, Number(i === 0));
				assert.equal(scan.duplicates, Number(i !== 0));
				const [mapped] = await mappings(host, sub);
				if (i === 0) await finish(host, sub);
				const record = await host.lookupAnalysis(sub.ownerId, mapped.analysisId);
				assert(record?.journal && record.execution);
				first ??= record;
				assert.deepEqual(record, first);
			}
			const rows = await check(host, sub, [[200, "notify"]]);
			const tasks = await host.harness.commit((tx) => tx.scanTasks({}, 20), context);
			const unique = await mappings(host, sub);
			assert.equal(tasks.items.length, 1);
			assert.equal(unique.length, 1);
			assert.equal(calls.model, 2);
			assert.equal(calls.model, rows[0].modelAttempts);
			assert.equal(rows[0].remaining, 2);
			const trace = await host.traceTask(sub.ownerId, rows[0].taskId);
			assert(trace);
			const tools = trace.tools.filter((entry) => entry.source === "executed").map((entry) => entry.tool);
			assert.deepEqual(tools, ["read_dependency", "fetch_release_range", "find_symbol_usage"]);
			assert.equal(rows[0].tools, 3);
			return {
				rows,
				scans,
				inputs: scans.reduce((n, c) => n + c.fetched, 0),
				unique: unique.length,
				tasks: tasks.items.length,
				calls,
				tools,
				allowedTools: first?.execution?.allowedTools,
				deadline: first?.execution?.deadline,
			};
		},
		options,
	);
}

export async function versions(directory: string) {
	const { options, items, clock } = localHost();
	const sub = await withAgent(
		directory,
		async (host) => {
			const initial = await subscribe(host);
			items.push(published(clock.now));
			await host.scheduler.tick();
			const proposal = await host.subscriptions.propose(initial.ownerId, {
				kind: "update",
				subscriptionId: initial.subscriptionId,
				rule: onlyBreaking,
			});
			const changed = await host.subscriptions.confirm(initial.ownerId, proposal.operationId);
			clock.now += initial.intervalMs;
			items.push(breaking(clock.now));
			await host.scheduler.tick();
			const mappingsBefore = await mappings(host, changed);
			assert.equal(mappingsBefore.length, 2);
			for (const event of mappingsBefore)
				assert.equal((await host.lookupAnalysis(initial.ownerId, event.analysisId))?.state.status, "pending");
			return changed;
		},
		options,
	);
	return withAgent(
		directory,
		async (host) => {
			const rows = await check(host, sub, [
				[200, "notify"],
				[210, "notify"],
			]);
			const notices = await host.inbox.list(sub.ownerId);
			const expected = [
				{ id: 200, version: 1, type: "removal" },
				{ id: 210, version: 2, type: "breaking" },
			];
			const actual = notices
				.map((n) => ({ id: n.releaseId, version: n.ruleVersion, type: n.changeType }))
				.sort((a, b) => a.id - b.id);
			assert.deepEqual(actual, expected);
			return { rows, expected, actual };
		},
		options,
	);
}

export async function pause(mode: "catchUp" | "skip") {
	return isolated(async (directory) => {
		const { options, items, clock } = localHost();
		return withAgent(
			directory,
			async (host) => {
				const { subscriptionId, ownerId } = await subscribe(host);
				const pause = await host.subscriptions.propose(ownerId, { kind: "pause", subscriptionId });
				const paused = await host.subscriptions.confirm(ownerId, pause.operationId);
				clock.now += 1000;
				items.push(published(clock.now));
				assert.deepEqual(await host.scheduler.tick(), []);
				const during = await mappings(host, paused);
				assert.equal(during.length, 0);
				clock.now += 1000;
				const resume = await host.subscriptions.propose(ownerId, { kind: "resume", subscriptionId, mode });
				const sub = await host.subscriptions.confirm(ownerId, resume.operationId);
				assert.equal(sub.lastResume?.mode, mode);
				const scans = await host.scheduler.tick();
				const rows = await check(host, sub, mode === "skip" ? [] : [[200, "notify"]]);
				return { rows, scans, during: during.length, lastResume: sub.lastResume, skipped: sub.skipped };
			},
			options,
		);
	});
}

export async function projects(directory: string) {
	const { options, items, clock } = localHost();
	return withAgent(
		directory,
		async (host) => {
			const a = await subscribe(host, "project-a");
			const b = await subscribe(host);
			items.push(published(clock.now));
			const scans = await host.scheduler.tick();
			const rows = [...(await check(host, a, [[200, "skip"]])), ...(await check(host, b, [[200, "notify"]]))];
			assert.deepEqual(
				rows.map((row) => row.impact),
				["not_found", "affected"],
			);
			const [notice] = await host.inbox.list(b.ownerId);
			assert.partialDeepStrictEqual(notice.location, {
				file: "src/index.ts",
				line: 1,
				importPath: "example-sdk/legacy",
				exportName: "parse",
				localName: "parseLegacy",
			});
			return { rows, scans, notice, message: formatNotification(notice) };
		},
		options,
	);
}

export async function insufficient() {
	const examples = [];
	for (const scenario of ["symbol", "pr", "barrel", "omit", "truncate", "exhaust"] as const) {
		const model = scenario === "omit" || scenario === "truncate" || scenario === "exhaust" ? scenario : undefined;
		const { options, clock, items, calls } = localHost(model);
		examples.push(
			await isolated((directory) =>
				withAgent(
					directory,
					async (host) => {
						const sub = await subscribe(host, scenario === "barrel" ? "barrel" : "project-b");
						if (scenario === "omit") items.push(published(clock.now - 1000), breaking(clock.now));
						else
							items.push(
								published(clock.now, scenario === "pr" || scenario === "symbol" ? scenario : "legacy-2"),
							);
						await host.scheduler.tick();
						const id = scenario === "pr" ? 120 : scenario === "symbol" ? 110 : scenario === "omit" ? 210 : 200;
						const failed = scenario === "truncate" || scenario === "exhaust";
						const rows = await check(host, sub, [[id, failed ? "failed" : "review"]]);
						const [row] = rows;
						if (failed) {
							assert.equal(row.reason, scenario === "truncate" ? "output_truncated" : "model_budget_exhausted");
							assert.equal(row.reports, 0);
						} else {
							assert.equal(row.impact, "uncertain");
							if (scenario === "omit") {
								assert.equal(row.coverage?.outcome, "uncovered");
								assert.deepEqual(row.coverage.missing, ["r2"]);
								assert.equal(row.reason, "missing_release_review");
							}
						}
						return { scenario, rows, calls };
					},
					options,
				),
			),
		);
	}
	return examples;
}

export async function reopen(directory: string) {
	const { options, clock, items } = localHost();
	const scans: CheckTrace[] = [];
	options.scheduler = { ...options.scheduler, onCheck: (scan) => scans.push(scan) };
	const sub = await withAgent(
		directory,
		async (host) => {
			const result = await subscribe(host);
			items.push(published(clock.now));
			await host.scheduler.tick();
			assert.equal((await mappings(host, result)).length, 1);
			return result;
		},
		options,
	);
	clock.now += 1000;
	const first = await withAgent(
		directory,
		async (host) => {
			const [scan] = await host.scheduler.tick();
			assert.equal(scan.duplicates, 1);
			assert.equal(scan.created.length, 0);
			await finish(host, sub);
			const [notice] = await host.inbox.list(sub.ownerId);
			assert(notice);
			return notice;
		},
		options,
	);
	clock.now += 1000;
	const offline = [
		breaking(clock.now),
		{
			...published(clock.now + 1, "docs"),
			id: 220,
			tag_name: "v2.2.0",
			html_url: first.releaseUrl.replace("v2.0.0", "v2.2.0"),
		},
	];
	items.push(...offline);
	clock.now += 1000;
	let rows: Awaited<ReturnType<typeof check>> = [];
	await runService(
		directory,
		async (host) => {
			assert.equal(scans.at(-1)?.created.length, offline.length);
			rows = await check(host, sub, [
				[200, "notify"],
				[210, "skip"],
				[220, "review"],
			]);
			assert.deepEqual(await host.inbox.get(sub.ownerId, first.notificationId), first);
			assert.equal((await host.inbox.list(sub.ownerId)).length, 1);
		},
		options,
	);
	return {
		rows,
		scans,
		offline: offline.map((r) => r.id),
		recovered: scans.at(-1)?.created.map((e) => e.releaseId),
		notificationId: first.notificationId,
	};
}
