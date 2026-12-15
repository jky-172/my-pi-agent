// Pin the admission observations to a real Durable publication, even when the listener fails.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { breaking, isolated, localHost, mappings, published, subscribe } from "../scripts/proactive-fixtures.ts";
import { AnalysisRecords } from "../src/analysis/task.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { type Admission, SubscriptionEvents } from "../src/scheduler/scheduler.ts";
import { Subscriptions } from "../src/subscriptions/subscription.ts";

test("throwing admission listeners preserve the whole batch and its order around publication", async (t) => {
	const warnings = t.mock.method(console, "error", () => {});
	await isolated(async (directory) => {
		const { options, items, clock } = localHost();
		assert(options.scheduler);
		items.push(breaking(clock.now), published(clock.now));
		const order: (Admission | string)[] = [];
		options.scheduler.onAdmission = (event) => {
			order.push(event);
			throw new Error("observer failed");
		};
		options.scheduler.onCheck = (check) => order.push(check.kind);
		await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				host.harness.observeCommits({
					advance({ changes }) {
						if (changes.some((c) => c.type === "task")) order.push("published");
					},
					end() {},
				});
				const [scan] = await host.scheduler.tick();
				const saved = await mappings(host, sub);
				assert.deepEqual(
					saved.map((e) => e.releaseId),
					[200, 210],
				);
				assert.deepEqual(scan.created, saved);
				const events = (kind: Admission["kind"]) =>
					saved.map((e) => ({ ...e, subscriptionId: sub.subscriptionId, kind }));
				assert.deepEqual(order, [
					...events("event_drafted"),
					...events("admission_drafted"),
					"published",
					...events("admission_committed"),
					"checked",
				]);
				assert.equal(warnings.mock.callCount(), 6);
				assert.deepEqual((await host.harness.snapshot(Subscriptions, context))?.items[0].schedule.cursor, {
					publishedAt: clock.now,
					releaseId: 210,
				});
			},
			options,
		);
	});
});

for (const target of ["", "2.1.0"]) {
	test(`revoking the ${target || "subscription"} grant after the last draft rolls back both admissions`, async () => {
		await isolated(async (directory) => {
			const { options, items, clock } = localHost();
			const policy = options.tools;
			assert(policy && options.scheduler);
			items.push(published(clock.now), breaking(clock.now));
			const seen: Admission[] = [];
			options.scheduler.onAdmission = (event) => {
				seen.push(event);
				if (event.kind === "admission_drafted" && event.releaseId === 210)
					policy.authorize = (scope) => scope.targetVersion !== target;
			};
			await withAgent(
				directory,
				async (host) => {
					const sub = await subscribe(host);
					const [scan] = await host.scheduler.tick();
					assert.partialDeepStrictEqual(scan, { kind: "failed", error: "scope_denied", created: [], after: null });
					assert.deepEqual(
						seen.map((e) => e.kind),
						["event_drafted", "event_drafted", "admission_drafted", "admission_drafted"],
					);
					const saved = await host.harness.snapshot(Subscriptions, context);
					assert.equal(saved?.items[0].schedule.lastError, "scope_denied");
					assert.equal(saved.items[0].schedule.cursor, undefined);
					assert.equal(await host.harness.snapshot(SubscriptionEvents, sub.subscriptionId, context), undefined);
					assert.deepEqual((await host.harness.commit((tx) => tx.scanTasks({}, 2), context)).items, []);
					for (const { taskId, analysisId } of seen.slice(0, 2)) {
						assert.equal(await host.harness.snapshot(AnalysisRecords, String(taskId), context), undefined);
						assert.equal(await host.lookupAnalysis(sub.ownerId, analysisId), undefined);
					}
				},
				options,
			);
		});
	});
}
