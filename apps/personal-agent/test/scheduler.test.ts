// Exercise the guarded SQLite admission boundary with an injected clock and in-memory GitHub pages.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { CommitPublication } from "@earendil-works/pi-durable";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { analysisRequests } from "../src/analysis/requests.ts";
import { demoAccess, freezeDemoProject, snapshotPath } from "../src/analysis/snapshots.ts";
import { AnalysisRecords, createDependencyAnalysisTask } from "../src/analysis/task.ts";
import { type Agent, runService, withAgent } from "../src/runtime/startup.ts";
import { type CheckTrace, SubscriptionEvents, scheduler } from "../src/scheduler/scheduler.ts";
import { Subscriptions } from "../src/subscriptions/subscription.ts";
import { readRelease } from "../src/tools/fetch-release-range.ts";
import { toolNames } from "../src/tools/protocol.ts";

const epoch = Date.parse("2026-01-01T00:00:00Z");
const next = { headers: { Link: '<https://untrusted.invalid>; rel="next"' } };
const model = settings("faux", "prepared", {});
const body = "Removed `parse` from `example-sdk/legacy`.";

function record(id = 200, tag = "v2.0.0", at = epoch) {
	return {
		id,
		tag_name: tag,
		published_at: new Date(at).toISOString(),
		draft: false,
		prerelease: false,
		body,
		html_url: `https://example.invalid/synthetic/example-sdk/releases/tag/${tag}`,
	};
}

function temporary(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "proactive-check-"));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	return directory;
}

async function subscribe(agent: Agent, projectId = "project-b") {
	const proposal = await agent.subscriptions.propose("demo", {
		kind: "create",
		projectId,
		packageName: "example-sdk",
		intervalMs: 100,
		projectSnapshotRef: freezeDemoProject(agent.directory, projectId),
		source: "offline",
	});
	return agent.subscriptions.confirm("demo", proposal.operationId);
}

// Compare the actual task table and records to the expected event list, independently of the trace.
async function inspect(agent: Agent, ids: number[], cursor?: number) {
	const saved = await agent.harness.snapshot(Subscriptions, context);
	assert(saved);
	const [sub] = saved.items;
	const events = (await agent.harness.snapshot(SubscriptionEvents, sub.subscriptionId, context))?.items ?? [];
	const tasks = await agent.harness.commit(
		(tx) => tx.scanTasks({ kind: "personal.dependency-analysis" }, 150),
		context,
	);
	assert.equal(tasks.items.length, ids.length);
	assert.deepEqual(
		events.map((e) => e.releaseId),
		ids,
	);
	assert.deepEqual(
		events.map((e) => e.taskId),
		tasks.items.map((t) => t.id),
	);
	assert.equal(sub.schedule.cursor?.releaseId, cursor);
	const records = [];
	for (const event of events) {
		const saved = await agent.lookupAnalysis("demo", event.analysisId);
		assert(saved?.execution);
		assert.equal(saved.taskId, event.taskId);
		assert.equal(saved.trigger?.subscriptionId, sub.subscriptionId);
		assert.equal(saved.trigger?.releaseId, event.releaseId);
		assert.deepEqual(saved.execution.allowedTools, toolNames);
		assert.deepEqual(saved.input.agent, model);
		assert.equal(saved.execution.deadline, saved.execution.createdAt + model.taskTimeoutMs);
		if (saved.state.status === "pending") assert.equal(saved.journal, undefined);
		records.push(saved);
	}
	return { records, sub };
}

test("one publication admits a complete unordered batch, including ties, without replaying history", async (t) => {
	const directory = temporary(t);
	let now = epoch;
	const pages = [
		[
			record(100, "v1.0.0"),
			record(150, "v1.5.0", epoch - 100),
			{ ...record(400), draft: true },
			{ ...record(500), prerelease: true },
			record(600, "v3.0.0-rc.1"),
			record(700, "nightly"),
		],
	];
	const offlineRequest: typeof fetch = async (url) => {
		const i = Number(new URL(String(url)).searchParams.get("page")) - 1;
		return Response.json(pages[i], i < pages.length - 1 ? next : undefined);
	};
	await withAgent(
		directory,
		async (agent) => {
			await subscribe(agent);
			const [initial] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(initial, { kind: "checked", created: [], after: null });
			await inspect(agent, []);
			assert.deepEqual(await agent.scheduler.tick(), []);
			now += 100;
			const old = record(200, "v2.0.0", now);
			pages.splice(0, 1, [record(210, "v2.1.0", now), old], [old, record(160, "v1.6.0", now - 1)]);
			const commits: CommitPublication[] = [];
			agent.harness.observeCommits({ advance: (p) => commits.push(p), end: () => {} });
			const [batch] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(batch, {
				kind: "checked",
				pages: 2,
				fetched: 4,
				duplicates: 1,
				before: null,
				after: { publishedAt: now, releaseId: 210 },
			});
			const { records } = await inspect(agent, [160, 200, 210], 210);
			assert.deepEqual(
				records.map((r) => r.input.releaseSnapshotRefs.length),
				[1, 2, 3],
			);
			const writes = commits.filter((c) => c.changes.some((x) => x.type === "task"));
			assert.equal(writes.length, 1);
			const docs = writes[0].changes.flatMap((c) => (c.type === "document" ? [c.record.kind] : []));
			for (const [kind, count] of [
				[Subscriptions.definition.kind, 1],
				[SubscriptionEvents.definition.kind, 1],
				[AnalysisRecords.definition.kind, 3],
				["personal.analysis-request", 3],
			] as const)
				assert.equal(docs.filter((k) => k === kind).length, count);
			now += 100;
			// Delayed publication with a lower key and another overlap. The watermark must not regress.
			pages.splice(0, 2, [old, record(170, "v1.7.0", epoch + 1)]);
			const [overlap] = await agent.scheduler.tick();
			assert.equal(overlap.duplicates, 1);
			assert.deepEqual(overlap.after, batch.after);
			const later = await inspect(agent, [160, 200, 210, 170], 210);
			assert.deepEqual(later.records.slice(0, 3), records);
		},
		{ scheduler: { now: () => now, model, offlineRequest } },
	);
});

for (const mixed of [false, true]) {
	test(`edited release time cannot move the cursor on ${mixed ? "a mixed scan" : "duplicate replay"}`, async (t) => {
		const directory = temporary(t);
		let now = epoch;
		const items = [record()];
		const options = { scheduler: { now: () => now, model, offlineRequest: async () => Response.json(items) } };
		const original = await withAgent(
			directory,
			async (agent) => {
				await subscribe(agent);
				await agent.scheduler.tick();
				return (await inspect(agent, [200], 200)).records[0];
			},
			options,
		);
		now += 1000;
		items[0] = record(200, "v2.0.0", now);
		if (mixed) items.push(record(210, "v2.1.0", epoch + 500));
		const expected = mixed ? { publishedAt: epoch + 500, releaseId: 210 } : { publishedAt: epoch, releaseId: 200 };
		await withAgent(
			directory,
			async (agent) => {
				const [scan] = await agent.scheduler.tick();
				assert.equal(scan.duplicates, 1);
				assert.deepEqual(
					scan.created.map((row) => row.releaseId),
					mixed ? [210] : [],
				);
				assert.deepEqual(scan.after, expected);
			},
			options,
		);
		now += 100;
		items.push(record(150, "v1.5.0", epoch));
		await withAgent(
			directory,
			async (agent) => {
				const [late] = await agent.scheduler.tick();
				assert.deepEqual(late.before, expected);
				assert.deepEqual(late.after, expected);
				const { records } = await inspect(agent, mixed ? [200, 210, 150] : [200, 150], expected.releaseId);
				assert.deepEqual(records[0], original);
			},
			options,
		);
	});
}

function secondRecord(id: number, at: number) {
	const item = record(id, `v2.0.${id}`, at);
	return { ...item, published_at: item.published_at.replace(".000Z", "Z") };
}

test("publication precision at first confirmation survives reopen and preserves the upstream cursor", async (t) => {
	const directory = temporary(t);
	let now = epoch + 400;
	const items = [secondRecord(190, epoch - 1000), record(191, "v1.9.1", epoch), record(192, "v1.9.2", now - 1)];
	const options = { scheduler: { now: () => now, model, offlineRequest: async () => Response.json(items) } };
	await withAgent(
		directory,
		async (agent) => {
			const sub = await subscribe(agent);
			assert.equal(sub.startAt, epoch + 400);
			now = epoch + 800;
			items.push(secondRecord(200, epoch));
			const [scan] = await agent.scheduler.tick();
			assert.deepEqual(
				scan.created.map((e) => e.releaseId),
				[200],
			);
			assert.deepEqual(scan.after, { publishedAt: epoch, releaseId: 200 });
			const { records } = await inspect(agent, [200], 200);
			const refs = records[0].input.releaseSnapshotRefs;
			assert.equal(readRelease(directory, refs.at(-1) ?? "").release.publishedAt, items[3].published_at);
		},
		options,
	);
	now += 1000;
	await withAgent(
		directory,
		async (agent) => {
			const [scan] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(scan, { kind: "checked", duplicates: 1, created: [] });
			assert.deepEqual(scan.after, { publishedAt: epoch, releaseId: 200 });
			await inspect(agent, [200], 200);
		},
		options,
	);
});

for (const mode of ["skip", "catchUp"] as const) {
	test(`publication precision at both pause boundaries honors ${mode} after reopen`, async (t) => {
		const directory = temporary(t);
		let now = epoch;
		const items = [
			secondRecord(200, epoch),
			record(201, "v2.0.201", epoch + 400),
			secondRecord(202, epoch + 1000),
			secondRecord(203, epoch + 2000),
			record(204, "v2.0.204", epoch + 2000),
			record(205, "v2.0.205", epoch + 2400),
		];
		const options = { scheduler: { now: () => now, model, offlineRequest: async () => Response.json(items) } };
		await withAgent(
			directory,
			async (agent) => {
				const { subscriptionId, ownerId } = await subscribe(agent);
				const api = agent.subscriptions;
				now += 400;
				const pause = await api.propose(ownerId, { kind: "pause", subscriptionId });
				await api.confirm(ownerId, pause.operationId);
				now += 2000;
				const resume = await api.propose(ownerId, { kind: "resume", subscriptionId, mode });
				await api.confirm(ownerId, resume.operationId);
			},
			options,
		);
		await withAgent(
			directory,
			async (agent) => {
				const [scan] = await agent.scheduler.tick();
				const ids = mode === "skip" ? [200, 203, 205] : [200, 201, 202, 203, 204, 205];
				assert.deepEqual(
					scan.created.map((e) => e.releaseId),
					ids,
				);
				await inspect(agent, ids, 205);
			},
			options,
		);
	});
}

test("publication precision excludes an entire second covered by confirmation and adjacent skips", async (t) => {
	let now = epoch + 400;
	const items = [secondRecord(200, epoch), secondRecord(210, epoch + 1000)];
	await withAgent(
		temporary(t),
		async (agent) => {
			const { subscriptionId, ownerId } = await subscribe(agent);
			const api = agent.subscriptions;
			for (const to of [epoch + 700, epoch + 1000]) {
				const pause = await api.propose(ownerId, { kind: "pause", subscriptionId });
				await api.confirm(ownerId, pause.operationId);
				now = to;
				const resume = await api.propose(ownerId, { kind: "resume", subscriptionId, mode: "skip" });
				await api.confirm(ownerId, resume.operationId);
			}
			await agent.scheduler.tick();
			await inspect(agent, [210], 210);
		},
		{ scheduler: { now: () => now, model, offlineRequest: async () => Response.json(items) } },
	);
});

test("a documentation-only successor retains earlier evidence but cannot notify for the earlier removal", async (t) => {
	const offlineRequest = async () =>
		Response.json([{ ...record(210, "v2.1.0"), body: "Documentation fixes." }, record()]);
	await withAgent(
		temporary(t),
		async (agent) => {
			const sub = await subscribe(agent);
			const [trace] = await agent.scheduler.tick();
			assert.equal(trace.created.length, 2);
			for (const { taskId } of trace.created) await agent.harness.waitForTask(taskId, context);
			const successor = await agent.lookupAnalysis("demo", trace.created[1].analysisId);
			assert.equal(successor?.input.releaseSnapshotRefs.length, 2);
			assert.equal(successor.report?.impact.kind, "uncertain");
			assert.equal(successor.decision?.kind, "review");
			assert.deepEqual(
				(await agent.inbox.list("demo")).map((n) => n.releaseId),
				[200],
			);
			assert.equal((await agent.inbox.history("demo")).length, 2);
			assert.equal((await agent.harness.snapshot(SubscriptionEvents, sub.subscriptionId, context))?.items.length, 2);
		},
		{ scheduler: { now: () => epoch, offlineRequest } },
	);
});

test("independent scans reading the same due revision cannot both advance or create tasks", async (t) => {
	const started = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	await withAgent(
		temporary(t),
		async (agent) => {
			await subscribe(agent);
			const first = agent.scheduler.tick();
			await started.promise;
			const { admit } = analysisRequests(
				agent.harness,
				createDependencyAnalysisTask(agent.directory),
				agent.directory,
			);
			const concurrent = scheduler(agent.harness, agent.directory, {}, admit, {
				model,
				now: () => epoch,
				offlineRequest: async () => Response.json([record()]),
			});
			try {
				const [winner] = await concurrent.tick();
				assert.equal(winner.created.length, 1);
			} finally {
				resume.resolve();
				await concurrent.stop();
			}
			const [stale] = await first;
			assert.equal(stale.kind, "stale");
			assert.deepEqual(stale.created, []);
			const { sub } = await inspect(agent, [200], 200);
			assert.equal(sub.schedule.attempts, 1);
		},
		{
			scheduler: {
				now: () => epoch,
				model,
				offlineRequest: async () => {
					started.resolve();
					await resume.promise;
					return Response.json([record(), record(210, "v2.1.0")]);
				},
			},
		},
	);
});

test("ten observations spanning restart, changed policy and terminal replay retain the original budget and result", async (t) => {
	const directory = temporary(t);
	let now = epoch;
	let hits = 0;
	const options = { scheduler: { now: () => now, model, offlineRequest: async () => Response.json([record()]) } };
	const queued = await withAgent(
		directory,
		async (agent) => {
			await subscribe(agent);
			const [first] = await agent.scheduler.tick();
			assert.equal(first.created.length, 1);
			return (await inspect(agent, [200], 200)).records[0];
		},
		options,
	);
	now += 100;
	const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
	let completed: Awaited<ReturnType<Agent["lookupAnalysis"]>>;
	await runService(
		directory,
		async (agent) => {
			await agent.harness.waitForTask(queued.taskId, context);
			completed = (await inspect(agent, [200], 200)).records[0];
			assert.equal(completed.report?.impact.kind, "affected");
			assert.equal(completed.execution?.deadline, queued.execution?.deadline);
			assert.equal(completed.journal?.attempts.length, 2);
			assert.equal(hits, 2);
		},
		{
			...options,
			tools: {
				authorize: demoAccess,
				resolveModel: () =>
					scriptedModel([
						() => {
							hits++;
							return fauxAssistantMessage(
								fauxToolCall("find_symbol_usage", { ...symbol, packageName: "example-sdk" }),
								{ stopReason: "toolUse" },
							);
						},
						() => {
							hits++;
							return fauxAssistantMessage(
								JSON.stringify({
									reviewed: ["r1"],
									locations: [],
									changes: [
										{
											...symbol,
											releaseId: 200,
											evidenceRef: "r1",
											changeType: "removal",
											evidenceSnippet: body,
										},
									],
								}),
							);
						},
					]),
			},
		},
	);
	await withAgent(
		directory,
		async (agent) => {
			const before = readdirSync(join(directory, "snapshots"));
			for (let i = 2; i < 10; i++) {
				now += 100;
				const [check] = await agent.scheduler.tick();
				assert.partialDeepStrictEqual(check, { kind: "checked", created: [], duplicates: 1 });
			}
			const { records, sub } = await inspect(agent, [200], 200);
			assert.equal(sub.schedule.attempts, 10);
			assert.deepEqual(records, [completed]);
			assert.deepEqual(readdirSync(join(directory, "snapshots")), before);
			assert.equal(hits, 2);
		},
		{ ...options, tools: { allowedTools: ["read_dependency", "fetch_release_range"] } },
	);
});

for (const interference of ["pause", "cancel", "update", "revoke"] as const) {
	test(`${interference} during page retrieval invalidates the whole pending batch`, async (t) => {
		let allowed = true;
		const start = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		await withAgent(
			temporary(t),
			async (agent) => {
				const sub = await subscribe(agent);
				const pending = agent.scheduler.tick();
				await start.promise;
				assert.deepEqual(await agent.scheduler.tick(), []);
				if (interference === "revoke") allowed = false;
				else {
					const { subscriptionId } = sub;
					const change = await agent.subscriptions.propose(
						"demo",
						interference === "update"
							? { kind: "update", subscriptionId, rule: { minimumImpact: "high", changeTypes: ["removal"] } }
							: { kind: interference, subscriptionId },
					);
					await agent.subscriptions.confirm("demo", change.operationId);
				}
				resume.resolve();
				const [trace] = await pending;
				assert.equal(trace.kind, interference === "revoke" ? "failed" : "stale");
				assert.equal(trace.created.length, 0);
				const after = await inspect(agent, []);
				if (interference === "revoke") assert.equal(after.sub.schedule.lastError, "scope_denied");
				else assert.equal(after.sub.schedule.attempts, 0);
				if (interference === "update") {
					await agent.scheduler.tick();
					const { records } = await inspect(agent, [200, 210], 210);
					assert.deepEqual(
						records.map((r) => r.trigger?.ruleVersion),
						[2, 2],
					);
				}
			},
			{
				scheduler: {
					now: () => epoch,
					model,
					offlineRequest: async () => {
						start.resolve();
						await resume.promise;
						return Response.json([record(), record(210, "v2.1.0")]);
					},
				},
				tools: { authorize: () => allowed },
			},
		);
	});
}

test("revocation after staging two tasks rolls back every task, request and event before retry", async (t) => {
	await withAgent(
		temporary(t),
		async (agent) => {
			await subscribe(agent);
			let allowed = true;
			const tools = { authorize: () => allowed };
			const definition = createDependencyAnalysisTask(agent.directory, undefined, tools);
			const { admit } = analysisRequests(agent.harness, definition, agent.directory, tools);
			const staged: string[] = [];
			let now = epoch;
			const checks = scheduler(
				agent.harness,
				agent.directory,
				tools,
				async (tx, input, trigger) => {
					const taskId = await admit(tx, input, trigger);
					staged.push(input.analysisId);
					if (staged.length === 2) allowed = false;
					return taskId;
				},
				{ model, now: () => now, offlineRequest: async () => Response.json([record(), record(210, "v2.1.0")]) },
			);
			try {
				const [failure] = await checks.tick();
				assert.equal(failure.error, "scope_denied");
				assert.equal(staged.length, 2);
				const { sub } = await inspect(agent, []);
				for (const analysisId of staged) assert.equal(await agent.lookupAnalysis("demo", analysisId), undefined);
				allowed = true;
				now = sub.schedule.nextCheckAt;
				await checks.tick();
				await inspect(agent, [200, 210], 210);
			} finally {
				await checks.stop();
			}
		},
		{ scheduler: { now: () => epoch } },
	);
});

test("a failed second page never moves the previous cursor; retries back off and a full response clears the error", async (t) => {
	let now = epoch;
	let failing = false;
	let sent = 0;
	const second = record(210, "v2.1.0");
	const offlineRequest: typeof fetch = async (url) => {
		sent++;
		if (String(url).endsWith("page=2")) return new Response("private", { status: 503 });
		return failing ? Response.json([second], next) : Response.json(sent === 1 ? [record()] : [record(), second]);
	};
	await withAgent(
		temporary(t),
		async (agent) => {
			await subscribe(agent);
			await agent.scheduler.tick();
			const original = await inspect(agent, [200], 200);
			now += 100;
			failing = true;
			for (let i = 1; i <= 14; i++) {
				const [trace] = await agent.scheduler.tick();
				assert.partialDeepStrictEqual(trace, { kind: "failed", error: "http_error", pages: 1, created: [] });
				const { sub, records } = await inspect(agent, [200], 200);
				assert.deepEqual(records, original.records);
				assert.equal(sub.schedule.failures, i);
				assert.equal(sub.schedule.nextCheckAt - now, Math.min(3600000, 1000 * 2 ** (i - 1)));
				assert.deepEqual(await agent.scheduler.tick(), []);
				now = sub.schedule.nextCheckAt;
			}
			failing = false;
			await agent.scheduler.tick();
			const { sub } = await inspect(agent, [200, 210], 210);
			assert.equal(sub.schedule.failures, 0);
			assert.equal(sub.schedule.lastError, undefined);
			assert.equal(sent, 30);
		},
		{ scheduler: { now: () => now, model, offlineRequest } },
	);
});

test("batch preflight rejects the 101st target across retries and reopens without publishing snapshots", async (t) => {
	const directory = temporary(t);
	const folder = join(directory, "snapshots");
	const items = Array.from({ length: 101 }, (_, i) => record(200 + i, `v2.0.${i}`));
	let now = epoch;
	const offlineRequest: typeof fetch = async (url) =>
		String(url).endsWith("page=1") ? Response.json(items.slice(0, 100), next) : Response.json(items.slice(100));
	const options = { scheduler: { now: () => now, model, offlineRequest } };
	const sub = await withAgent(directory, (agent) => subscribe(agent), options);
	const initial = [`${sub.projectSnapshotRef}.json`];
	assert.deepEqual(readdirSync(folder), initial);
	const counts = [];
	for (let attempt = 1; attempt <= 3; attempt++) {
		await withAgent(
			directory,
			async (agent) => {
				const [trace] = await agent.scheduler.tick();
				assert.partialDeepStrictEqual(trace, {
					kind: "failed",
					error: "release_limit",
					pages: 2,
					fetched: 101,
					created: [],
					after: null,
				});
				const { sub } = await inspect(agent, []);
				assert.equal(sub.schedule.failures, attempt);
				assert.equal(sub.schedule.nextCheckAt - now, 1000 * 2 ** (attempt - 1));
				now = sub.schedule.nextCheckAt;
			},
			options,
		);
		counts.push(readdirSync(folder).length);
	}
	assert.deepEqual(counts, [1, 1, 1]);
	assert.deepEqual(readdirSync(folder), initial);
});

test("batch preflight checks the last target's grant before publishing the first", async (t) => {
	const directory = temporary(t);
	await withAgent(
		directory,
		async (agent) => {
			const sub = await subscribe(agent);
			const [trace] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(trace, { kind: "failed", error: "scope_denied", created: [], after: null });
			await inspect(agent, []);
			assert.deepEqual(readdirSync(join(directory, "snapshots")), [`${sub.projectSnapshotRef}.json`]);
		},
		{
			tools: { authorize: (scope) => scope.targetVersion !== "2.1.0" },
			scheduler: {
				now: () => epoch,
				model,
				offlineRequest: async () => Response.json([record(), record(210, "v2.1.0")]),
			},
		},
	);
});

test("batch preflight counts unknown tags, accepts exactly 100 refs and skips already mapped targets", async (t) => {
	const directory = temporary(t);
	let now = epoch;
	// The highest new version is in the middle of publication order. Only its range exceeds the limit.
	const history = Array.from({ length: 97 }, (_, i) => record(i + 1, `v1.1.${i}`, epoch - 1));
	const targets = [record(), record(210, "v3.0.0"), record(220, "v2.1.0")];
	const page = [record(300, "nightly"), ...history];
	const offlineRequest: typeof fetch = async (url) =>
		String(url).endsWith("page=1") ? Response.json(page, next) : Response.json(targets);
	await withAgent(
		directory,
		async (agent) => {
			const sub = await subscribe(agent);
			const [failed] = await agent.scheduler.tick();
			assert.equal(failed.error, "release_limit");
			assert.deepEqual(readdirSync(join(directory, "snapshots")), [`${sub.projectSnapshotRef}.json`]);
			now = (await inspect(agent, [])).sub.schedule.nextCheckAt;
			const last = page.pop();
			assert(last);
			const [success] = await agent.scheduler.tick();
			assert.equal(success.kind, "checked");
			const { records } = await inspect(agent, [200, 210, 220], 220);
			assert.deepEqual(
				records.map((r) => r.input.releaseSnapshotRefs.length),
				[98, 100, 99],
			);
			const files = readdirSync(join(directory, "snapshots"));
			assert.equal(files.length, 101);
			page.push(last);
			now += sub.intervalMs;
			const [replay] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(replay, { kind: "checked", duplicates: 3, created: [] });
			assert.deepEqual(readdirSync(join(directory, "snapshots")), files);
			assert.deepEqual((await inspect(agent, [200, 210, 220], 220)).records, records);
		},
		{ scheduler: { now: () => now, model, offlineRequest } },
	);
});

for (const failure of [
	"page_limit",
	"release_limit",
	"timeout",
	"rate_limited",
	"network_error",
	"snapshot_invalid",
	"invalid_response",
] as const) {
	test(`${failure} does not enqueue or advance`, async (t) => {
		const offlineRequest: typeof fetch = async (url) => {
			switch (failure) {
				case "page_limit":
					return Response.json([record()], next);
				case "release_limit":
					return String(url).endsWith("page=1")
						? Response.json(
								Array.from({ length: 100 }, (_, i) => record(i + 1, `v1.1.${i}`, epoch - 1)),
								next,
							)
						: Response.json([record()]);
				case "timeout":
					throw new DOMException("secret", "TimeoutError");
				case "rate_limited":
					return new Response("secret", { status: 429 });
				case "network_error":
					throw new Error("secret");
				case "snapshot_invalid":
					return Response.json([{ ...record(), html_url: "https://untrusted.invalid" }]);
				case "invalid_response":
					return Response.json([record(), { ...record(), body: "secret" }]);
			}
		};
		await withAgent(
			temporary(t),
			async (agent) => {
				await subscribe(agent);
				const [trace] = await agent.scheduler.tick();
				assert.partialDeepStrictEqual(trace, { kind: "failed", error: failure, created: [], after: null });
				const { sub } = await inspect(agent, []);
				assert.equal(sub.schedule.lastError, failure);
				assert.equal(sub.schedule.failures, 1);
			},
			{ scheduler: { now: () => epoch, model, offlineRequest } },
		);
	});
}

test("a missing project snapshot cannot be replaced by a new checkout or advance progress", async (t) => {
	await withAgent(
		temporary(t),
		async (agent) => {
			const sub = await subscribe(agent);
			unlinkSync(snapshotPath(agent.directory, sub.projectSnapshotRef));
			const [trace] = await agent.scheduler.tick();
			assert.partialDeepStrictEqual(trace, { kind: "failed", error: "snapshot_missing" });
			await inspect(agent, []);
		},
		{ scheduler: { now: () => epoch, model, offlineRequest: async () => Response.json([record()]) } },
	);
});

test("one slow subscription cannot block another; stopping cancels the stalled page and drains checks", async (t) => {
	const ready = Promise.withResolvers<CheckTrace>();
	let calls = 0;
	let cancelled = false;
	const offlineRequest: typeof fetch = async (_url, init) => {
		if (++calls === 1)
			return new Promise((_resolve, reject) =>
				init?.signal?.addEventListener("abort", () => {
					cancelled = true;
					reject(new Error("aborted"));
				}),
			);
		return Response.json([record()]);
	};
	await withAgent(
		temporary(t),
		async (agent) => {
			const a = await subscribe(agent, "project-a");
			const b = await subscribe(agent);
			const pending = agent.scheduler.tick();
			const check = await ready.promise;
			assert.equal(check.subscriptionId, b.subscriptionId);
			assert.equal(check.kind, "checked");
			await agent.scheduler.stop();
			const [cancelledCheck] = await pending;
			assert.equal(cancelledCheck.error, "cancelled");
			assert.equal(cancelled, true);
			assert.deepEqual(await agent.scheduler.tick(), []);
			assert.equal(calls, 2);
			assert.equal((await agent.subscriptions.get("demo", a.subscriptionId))?.schedule.attempts, 0);
			assert.equal((await agent.harness.snapshot(SubscriptionEvents, b.subscriptionId, context))?.items.length, 1);
			assert.equal((await agent.harness.commit((tx) => tx.scanTasks({}, 5), context)).items.length, 1);
		},
		{ scheduler: { now: () => epoch, model, offlineRequest, onCheck: ready.resolve } },
	);
});

test("a scheduled GitHub grant replays pinned pages on takeover, never the live transport or a synthetic grant", async (t) => {
	const directory = temporary(t);
	const tools = {
		authorize: (scope: { source?: string }) => scope.source === "github",
		githubRequest: t.mock.fn(async () =>
			Response.json([
				{
					...record(291, "v2.9.1"),
					html_url: "https://github.com/eemeli/yaml/releases/tag/v2.9.1",
					body: "Removed `parse` from `yaml`.",
				},
			]),
		),
	};
	const queued = await withAgent(
		directory,
		async (agent) => {
			const op = await agent.subscriptions.propose("demo", {
				kind: "create",
				projectId: "pi",
				packageName: "yaml",
				source: "github",
				intervalMs: 100,
				projectSnapshotRef: freezeDemoProject(directory, "pi"),
			});
			await agent.subscriptions.confirm("demo", op.operationId);
			const [check] = await agent.scheduler.tick();
			assert.equal(check.kind, "checked");
			return check.created[0];
		},
		{ tools, scheduler: { now: () => epoch } },
	);
	await withAgent(
		directory,
		async (agent) => {
			await agent.harness.waitForTask(queued.taskId, context);
			const task = await agent.lookupAnalysis("demo", queued.analysisId);
			assert.equal(task?.input.source, "github");
			assert.equal(task.input.maxPages, 0);
			assert.equal(readRelease(directory, task.input.releaseSnapshotRefs[0]).release.releaseId, 291);
			assert.equal(task.report?.impact.kind, "uncertain");
			const evidence = task.evidence.find((e) => e.kind === "load_releases");
			assert.equal(evidence?.value.coverage.source, "github");
			assert(evidence.value.coverage.gaps.includes("unverified_collection"));
			assert.equal(tools.githubRequest.mock.callCount(), 1);
		},
		{ tools },
	);
});
