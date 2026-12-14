// Run every isolated acceptance case without rewriting the checked-in experiment.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, sep } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	detached,
	duplicates,
	insufficient,
	pause,
	persistence,
	personalization,
	projects,
	reopen,
	versions,
} from "../scripts/proactive-cases.ts";
import {
	breaking,
	finish,
	isolated,
	localHost,
	mappings,
	published,
	subscribe,
} from "../scripts/proactive-fixtures.ts";
import { revocation } from "../scripts/proactive-revocation.ts";
import { settings } from "../src/agent/model.ts";
import { analysisRequests } from "../src/analysis/requests.ts";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { createDependencyAnalysisTask } from "../src/analysis/task.ts";
import { analysisTrace } from "../src/analysis/trace.ts";
import { Inbox } from "../src/inbox/decision.ts";
import { runService, withAgent } from "../src/runtime/startup.ts";

for (const run of [persistence, detached, personalization, duplicates, versions, projects, reopen]) {
	test(run.name, { timeout: 30000 }, async () => {
		await isolated<unknown>(run);
	});
}
test("explicit catch-up and skip", async () => {
	await pause("catchUp");
	await pause("skip");
});
test("weak evidence and model stops", async () => {
	await insufficient();
});
test("revocation across admission, recovery, publication and reads", async () => {
	await revocation();
});

for (const [point, grant] of [
	["reserved", "authorize"],
	["authorized", "authorize"],
	["authorized", "allowRepository"],
	["inbox_drafted", "allowRepository"],
] as const) {
	test(`replacing ${grant} at ${point} prevents further I/O and publication`, async (t) => {
		await isolated(async (directory) => {
			const { options, items, clock, calls } = localHost("match");
			const policy = options.tools;
			assert(policy);
			policy.allowRepository = () => true;
			const reads = t.mock.method(fs, "readFileSync");
			syncBuiltinESMExports();
			t.after(() => {
				reads.mock.restore();
				syncBuiltinESMExports();
			});
			const folder = join(directory, "snapshots") + sep;
			const sample = () => ({
				...calls,
				files: reads.mock.calls.filter((c) => String(c.arguments[0]).startsWith(folder)).length,
			});
			let before: ReturnType<typeof sample> | undefined;
			options.onTrace = (event) => {
				if (
					before ||
					(point === "reserved" ? event.point !== point : event.kind !== point || event.phase !== "finalize")
				)
					return;
				before = sample();
				policy[grant] = () => false;
			};
			await withAgent(
				directory,
				async (host) => {
					const { ownerId } = await subscribe(host);
					items.push(published(clock.now));
					const [scan] = await host.scheduler.tick();
					const [row] = scan.created;
					await host.harness.waitForTask(row.taskId, context);
					assert(before);
					assert(before.files > 0);
					assert.deepEqual(sample(), before);
					const saved = await host.lookupAnalysis(ownerId, row.analysisId);
					assert.equal(saved?.state.outcome?.status, "failed");
					assert.partialDeepStrictEqual(saved.state.outcome.error.detail, { code: "scope_denied" });
					assert.equal(saved.report, undefined);
					assert.equal(saved.decision, undefined);
					assert.deepEqual((await host.harness.snapshot(Inbox, ownerId, context))?.items ?? [], []);
					if (grant === "authorize") assert.equal(host.authorize(saved.input), false);
				},
				options,
			);
		});
	});
}

test("a replaced repository grant stops pagination before page two", async () => {
	await isolated(async (directory) => {
		const { options, clock } = localHost();
		const policy = options.tools;
		assert(policy && options.scheduler);
		let requests = 0;
		options.scheduler.offlineRequest = async () => {
			requests++;
			policy.allowRepository = () => false;
			return requests === 1
				? Response.json([published(clock.now)], { headers: { Link: '<https://untrusted.invalid>; rel="next"' } })
				: Response.json([]);
		};
		await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				const [scan] = await host.scheduler.tick();
				assert.equal(requests, 1);
				assert.equal(scan.error, "scope_denied");
				assert.equal(scan.after, null);
				assert.deepEqual(await mappings(host, sub), []);
			},
			options,
		);
	});
});

test("a trace rechecks replaced project authorization after reading observations", async () => {
	await isolated(async (directory) => {
		const { options, items, clock } = localHost();
		const policy = options.tools;
		assert(policy);
		await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				items.push(published(clock.now));
				await host.scheduler.tick();
				const [row] = await finish(host, sub);
				const task = createDependencyAnalysisTask(directory, undefined, policy);
				let queried = false;
				const requests = analysisRequests(host.harness, task, directory, policy, {
					record() {},
					closing() {},
					async close() {},
					async read() {
						queried = true;
						policy.authorize = () => false;
						return [];
					},
				});
				const trace = await requests.traceTask(sub.ownerId, row.taskId);
				assert(queried);
				assert.equal(trace, undefined);
			},
			options,
		);
	});
});

test("a revoked usage grant hides both the inbox entry and the task trace", async () => {
	await isolated(async (directory) => {
		const { options, items, clock } = localHost();
		let granted = true;
		options.tools = { ...options.tools, allowTool: (_scope, name) => name !== "find_symbol_usage" || granted };
		await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				items.push(published(clock.now));
				await host.scheduler.tick();
				const [row] = await finish(host, sub);
				assert.equal(row.decision?.kind, "notify");
				granted = false;
				assert.deepEqual(await host.inbox.history(sub.ownerId), []);
				assert.deepEqual(await host.inbox.list(sub.ownerId), []);
				assert.equal(await host.traceTask(sub.ownerId, row.taskId), undefined);
				assert.equal(await host.traceAnalysis(sub.ownerId, row.analysisId), undefined);
			},
			options,
		);
	});
});

for (const status of ["faulted", "orphaned"] as const) {
	test(`Durable ${status} trace exposes only safe terminal codes`, async () => {
		await isolated(async (directory) => {
			const { options, items, clock } = localHost();
			const saved = await withAgent(
				directory,
				async (host) => {
					const sub = await subscribe(host);
					items.push(published(clock.now));
					const [scan] = await host.scheduler.tick();
					return host.lookupAnalysis(sub.ownerId, scan.created[0].analysisId);
				},
				options,
			);
			assert.equal(saved?.state.status, "pending");
			const secret = "private-error-sentinel";
			// Supply scheduler outcomes to the projection only. The underlying task never runs in this test.
			type Outcome = NonNullable<Parameters<typeof analysisTrace>[0]["state"]["outcome"]>;
			const cases: [Outcome, string][] =
				status === "faulted"
					? [
							[
								{ status, error: { message: secret, detail: { reason: "restart_limit", internal: secret } } },
								"restart_limit",
							],
							[{ status, error: { message: secret, detail: { reason: secret } } }, "task_faulted"],
							[{ status, error: { message: "restart_limit" } }, "task_faulted"],
							[{ status, error: { message: secret, detail: null } }, "task_faulted"],
							[{ status, error: { message: secret, detail: [{ reason: "restart_limit" }] } }, "task_faulted"],
						]
					: [
							[{ status, reason: "missing_task" }, "missing_task"],
							[{ status, reason: "task_too_old" }, "task_too_old"],
							[{ status, reason: "migration_failed" }, "migration_failed"],
							[{ status, reason: secret }, "task_orphaned"],
							[{ status, reason: "restart_limit" }, "task_orphaned"],
						];
			for (const [outcome, expected] of cases) {
				const trace = await analysisTrace({ ...saved, state: { status: "terminal", outcome } });
				assert.equal(trace?.status, status);
				assert.equal(trace.reason, expected);
				assert.equal(trace.termination, expected);
				assert.equal(trace.reportId, undefined);
				assert.equal(trace.decision, undefined);
				assert(!JSON.stringify(trace).includes(secret));
			}
		});
	});
}

test("an event identity belongs to the scheduler and is not a demo CLI request", async () => {
	await isolated(async (directory) => {
		const { options, items, clock } = localHost();
		const id = await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				items.push(published(clock.now));
				await host.scheduler.tick();
				const [row] = await finish(host, sub);
				const saved = await host.lookupAnalysis(sub.ownerId, row.analysisId);
				assert(saved?.report);
				await assert.rejects(host.submitAnalysis(saved.input), { code: "invalid_input" });
				return row.analysisId;
			},
			options,
		);
		for (const [script, command] of [
			["analysis", "evidence"],
			["agent", "report"],
		]) {
			const cli = join(import.meta.dirname, "../scripts", `${script}.ts`);
			const result = spawnSync(process.execPath, ["--conditions=source", cli, directory, command, id], {
				encoding: "utf8",
			});
			assert.equal(result.status, 1);
			assert.match(result.stderr, /unauthorized_task/);
			assert.equal(result.stdout, "");
		}
	});
});

for (const entry of ["analysis", "agent", "service"] as const) {
	test(`${entry} cannot resume a subscription under demo permissions`, { timeout: 30000 }, async () => {
		await isolated(async (root) => {
			const directory = entry === "agent" ? join(root, "analysis-manual") : root;
			const { options, items, clock, calls } = localHost("match");
			const { sub, row, original, manual } = await withAgent(
				directory,
				async (host) => {
					const sub = await subscribe(host, "project-b", "second");
					items.push(published(clock.now));
					const [scan] = await host.scheduler.tick();
					const [row] = scan.created;
					if (entry === "agent") {
						const op = await host.subscriptions.propose(sub.ownerId, {
							kind: "cancel",
							subscriptionId: sub.subscriptionId,
						});
						await host.subscriptions.confirm(sub.ownerId, op.operationId);
					}
					const input = freezeInput(directory, demoRequest("manual"));
					if (entry === "agent") input.agent = settings("faux", "prepared", {});
					const manual = await host.submitAnalysis(input);
					const original = await host.lookupAnalysis(sub.ownerId, row.analysisId);
					assert.equal(original?.state.status, "pending");
					return { sub, row, original, manual };
				},
				options,
			);
			if (entry === "service") {
				await assert.rejects(
					runService(directory, async () => assert.fail("unexpected service start")),
					{
						code: "scope_denied",
						message: "subscription_host_required",
					},
				);
			} else {
				const cli = join(import.meta.dirname, "../scripts", `${entry}.ts`);
				const command = entry === "agent" ? "resume-faux" : "resume";
				const result = spawnSync(process.execPath, ["--conditions=source", cli, root, command, "manual"], {
					encoding: "utf8",
					timeout: 20000,
				});
				assert.ifError(result.error);
				assert.equal(result.stderr.includes(sub.ownerId), false);
				assert.equal(result.stderr.includes(sub.subscriptionId), false);
				assert.doesNotMatch(result.stderr, /taskId|evidenceRefs/);
				assert.equal(result.stdout, "");
				assert.equal(result.status, 1);
				assert.match(result.stderr, /subscription_host_required/);
			}
			await withAgent(
				directory,
				async (host) => {
					assert.deepEqual(await host.lookupAnalysis(sub.ownerId, row.analysisId), original);
					assert.equal((await host.harness.getTask(manual.taskId, context))?.state.status, "pending");
					assert.deepEqual(await mappings(host, sub), [row]);
					assert.deepEqual((await host.harness.snapshot(Inbox, sub.ownerId, context))?.items ?? [], []);
				},
				options,
			);

			// Only runService can wake these original tasks. No waitForTask, resume or due scan.
			const completed = Promise.withResolvers<void>();
			options.onTrace = (event) => {
				if (event.taskId !== row.taskId) return;
				if (event.kind === "failed") completed.reject(new Error("subscription failed"));
				if (event.kind === "committed" && event.phase === "finalize") completed.resolve();
			};
			const timer = setTimeout(() => completed.reject(new Error("no automatic recovery")), 10000);
			try {
				await runService(
					directory,
					async (host) => {
						await completed.promise;
						assert.equal(calls.http, 1);
						const saved = await host.lookupAnalysis(sub.ownerId, row.analysisId);
						assert.equal(saved?.state.outcome?.status, "completed");
						assert.equal(saved.taskId, row.taskId);
						assert.deepEqual(saved.trigger, original.trigger);
						assert.equal(saved.execution?.deadline, original.execution?.deadline);
						assert.equal(saved.journal?.attempts.length, 2);
						assert.equal((await host.inbox.list(sub.ownerId)).length, 1);
						assert.equal((await host.inbox.history(sub.ownerId)).length, 1);
						assert.deepEqual(await mappings(host, sub), [row]);
					},
					options,
				);
			} finally {
				clearTimeout(timer);
			}
		});
	});
}

test("manual resume prints only the requested demo trace", async () => {
	await isolated(async (directory) => {
		await withAgent(directory, async (host) => {
			for (const id of ["unrelated", "manual"]) await host.submitAnalysis(freezeInput(directory, demoRequest(id)));
		});
		const cli = join(import.meta.dirname, "../scripts/analysis.ts");
		const result = spawnSync(process.execPath, ["--conditions=source", cli, directory, "resume", "manual"], {
			encoding: "utf8",
			timeout: 20000,
		});
		assert.ifError(result.error);
		assert.equal(result.status, 0);
		assert.match(result.stdout, /"completed"/);
		assert.match(result.stderr, /"analysisId":"manual"/);
		assert.equal(result.stderr.includes("unrelated"), false);
	});
});

for (const kind of ["pause", "cancel"] as const) {
	test(`${kind} leaves admitted work intact and stops new admissions`, async () => {
		await isolated(async (directory) => {
			const { options, items, clock } = localHost();
			await withAgent(
				directory,
				async (host) => {
					const sub = await subscribe(host);
					items.push(published(clock.now));
					await host.scheduler.tick();
					const op = await host.subscriptions.propose(sub.ownerId, { kind, subscriptionId: sub.subscriptionId });
					await host.subscriptions.confirm(sub.ownerId, op.operationId);
					clock.now += sub.intervalMs;
					items.push(breaking(clock.now));
					assert.deepEqual(await host.scheduler.tick(), []);
					const [row] = await finish(host, sub);
					assert.equal(row.releaseId, 200);
					assert.equal(row.ruleVersion, 1);
					assert.equal(row.decision?.kind, "notify");
					assert.equal((await mappings(host, sub)).length, 1);
				},
				options,
			);
		});
	});
}

test("skip preserves an unchecked release from before the pause", async () => {
	await isolated(async (directory) => {
		const { options, items, clock } = localHost();
		await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				const { ownerId, subscriptionId } = sub;
				items.push(published(clock.now));
				clock.now++;
				const pause = await host.subscriptions.propose(ownerId, { kind: "pause", subscriptionId });
				await host.subscriptions.confirm(ownerId, pause.operationId);
				items.push(breaking(clock.now));
				clock.now++;
				const resume = await host.subscriptions.propose(ownerId, { kind: "resume", subscriptionId, mode: "skip" });
				await host.subscriptions.confirm(ownerId, resume.operationId);
				const [scan] = await host.scheduler.tick();
				assert.deepEqual(
					scan.created.map((event) => event.releaseId),
					[200],
				);
				assert.equal(scan.after?.releaseId, 200);
				assert.equal((await mappings(host, sub)).length, 1);
			},
			options,
		);
	});
});
