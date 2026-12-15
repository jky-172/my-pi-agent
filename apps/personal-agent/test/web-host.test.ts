// Guard host ownership on reopen and preserve the last real check across subscription commands.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { isolated, localHost, published, subscribe } from "../scripts/proactive-fixtures.ts";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { runService, withAgent } from "../src/runtime/startup.ts";
import { offlineHost } from "../src/web/offline.ts";
import { workbench } from "../src/web/workbench.ts";

test("foreign subscription work stays pending, even if its owner has the same name", async () => {
	await isolated(async (dir) => {
		const source = localHost();
		const event = await withAgent(
			dir,
			async (agent) => {
				await subscribe(agent);
				source.items.push(published(source.clock.now));
				const [scan] = await agent.scheduler.tick();
				return scan.created[0];
			},
			source.options,
		);
		await assert.rejects(
			runService(dir, async () => assert.fail("unexpected resume"), offlineHost(["demo"])),
			{
				message: "workbench_directory_required",
			},
		);
		await withAgent(
			dir,
			async (agent) => {
				assert.equal((await agent.lookupAnalysis("demo", event.analysisId))?.state.status, "pending");
			},
			source.options,
		);
	});
});

test("one registered directory reopens without sharing a second writer or refreshing its inputs", async () => {
	await isolated(async (dir) => {
		const first = offlineHost(["demo"]);
		await runService(
			dir,
			async (agent) => {
				await assert.rejects(
					runService(dir, async () => assert.fail(), offlineHost(["demo"])),
					InstanceBusyError,
				);
				const input = first.analysis("demo", "request", "project-b", "example-sdk", "2.0.0");
				assert(input);
				assert(!agent.authorize({ ...input, projectSnapshotRef: "f".repeat(64) }));
				assert(!agent.authorize({ ...input, source: "github" }));
				assert(!agent.authorize({ ...input, ownerId: "second" }));
				await agent.submitAnalysis(input);
			},
			first,
		);
		const next = offlineHost(["demo"]);
		await runService(
			dir,
			async (agent) => {
				const saved = await agent.lookupAnalysis("demo", "request");
				assert.deepEqual(saved?.input, next.analysis("demo", "request", "project-b", "example-sdk", "2.0.0"));
			},
			next,
		);
	});
});

test("the manual host cannot wake a pending workbench analysis even before the first subscription", async () => {
	await isolated(async (dir) => {
		const first = offlineHost(["demo"]);
		const { taskId } = await withAgent(
			dir,
			async (agent) => {
				await first.beforeResume(agent);
				assert.deepEqual(await agent.subscriptions.list("demo"), []);
				return agent.submitAnalysis(first.analysis("demo", "pending", "project-b", "example-sdk", "2.0.0"));
			},
			first,
		);
		await assert.rejects(
			runService(dir, async () => assert.fail("unexpected resume")),
			{
				message: "workbench_host_required",
			},
		);
		const next = offlineHost(["demo"]);
		await runService(
			dir,
			async (agent) => {
				await agent.harness.waitForTask(taskId, context);
				const finished = await agent.lookupAnalysis("demo", "pending");
				assert.equal(finished?.taskId, taskId);
				assert.equal(finished.report?.impact.kind, "affected");
			},
			{
				...next,
				async beforeResume(agent) {
					await next.beforeResume(agent);
					const queued = await agent.lookupAnalysis("demo", "pending");
					assert.equal(queued?.state.status, "pending");
					assert.equal(queued.journal, undefined);
				},
			},
		);
	});
});

for (const mode of ["skip", "catchUp"] as const) {
	test(`resume (${mode}) preserves the failed check until the next successful scan`, async () => {
		await isolated(async (dir) => {
			const host = offlineHost(["demo"]);
			const failedAt = Date.UTC(2026, 0, 1);
			let now = failedAt;
			await withAgent(
				dir,
				async (agent) => {
					await host.beforeResume(agent);
					const { subscriptionId, ownerId } = await subscribe(agent);
					const api = workbench(agent, host, ownerId);
					assert.equal((await agent.scheduler.tick())[0].kind, "failed");
					now++;
					const pause = await api.propose({ kind: "pause", subscriptionId });
					await api.operations(pause.operationId, "confirm");
					now++;
					const resume = await api.propose({ kind: "resume", subscriptionId, mode });
					await api.operations(resume.operationId, "confirm");
					const [waiting] = await api.subscriptions();
					assert.equal(waiting.lastCheckAt, failedAt);
					assert.equal(waiting.lastError, "http_error");
					assert.equal(waiting.nextCheckAt, now);
					assert.equal(waiting.attempts, 1);
					assert.equal((await agent.scheduler.tick())[0].kind, "checked");
					const [checked] = await api.subscriptions();
					assert.equal(checked.lastCheckAt, now);
					assert.equal(checked.lastError, undefined);
					assert.equal(checked.attempts, 2);
				},
				{
					tools: host.tools,
					scheduler: {
						now: () => now,
						offlineRequest: async () =>
							now === failedAt ? new Response(null, { status: 503 }) : Response.json([]),
					},
				},
			);
		});
	});
}
