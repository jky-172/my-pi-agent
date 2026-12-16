// Count I/O across revocation boundaries independently of the business journal and telemetry.
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, sep } from "node:path";
import { mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { load } from "../src/analysis/store.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { isolated, localHost, mappings, published, subscribe } from "./proactive-fixtures.ts";

const points = [
	"before_scan",
	"after_fetch",
	"before_resume",
	"report_drafted",
	"inbox_drafted",
	"before_detail",
] as const;
type Point = (typeof points)[number];

export async function revocation() {
	const results = [];
	for (const point of points) results.push(await isolated((directory) => probe(point, directory)));
	return results;
}

async function probe(point: Point, directory: string) {
	const { clock, items, options, calls } = localHost("match");
	const reads = mock.method(fs, "readFileSync");
	syncBuiltinESMExports();
	const folder = join(directory, "snapshots") + sep;
	function sample() {
		return { ...calls, files: reads.mock.calls.filter((c) => String(c.arguments[0]).startsWith(folder)).length };
	}
	let baseline: ReturnType<typeof sample> | undefined;
	function revoke() {
		assert.equal(baseline, undefined);
		baseline = sample();
	}
	const allowed = options.tools?.authorize;
	const transport = options.scheduler?.offlineRequest;
	assert(allowed && transport);
	options.tools = { ...options.tools, authorize: (scope) => !baseline && allowed(scope) };
	options.scheduler = {
		...options.scheduler,
		offlineRequest: async (url, init) => {
			const response = await transport(url, init);
			if (point === "after_fetch") revoke();
			return response;
		},
	};
	options.onTrace = (event) => {
		if (event.kind === point) revoke();
	};
	try {
		const sub = await withAgent(
			directory,
			async (host) => {
				const sub = await subscribe(host);
				const before = sample().files;
				load(directory, sub.projectSnapshotRef);
				assert.equal(sample().files, before + 1);
				items.push(published(clock.now));
				if (point === "before_scan") revoke();
				const [scan] = await host.scheduler.tick();
				if (point === "before_scan" || point === "after_fetch") {
					assert.equal(scan.kind, "failed");
					assert.equal(scan.error, "scope_denied");
					assert.equal(scan.after, null);
				} else assert.equal(scan.created.length, 1);
				return sub;
			},
			options,
		);
		if (point === "before_resume") revoke();
		const result = await withAgent(
			directory,
			async (host) => {
				const { ownerId } = sub;
				const tasks = await mappings(host, sub);
				const [task] = tasks;
				assert.equal(tasks.length, Number(point !== "before_scan" && point !== "after_fetch"));
				let notificationId = "";
				let reportId = "";
				let outcome = "not_admitted";
				if (task) {
					host.harness.resume();
					await host.harness.waitForTask(task.taskId, context);
					// Internal audit only. No raw record is sent to the simulated client.
					const saved = await host.lookupAnalysis(ownerId, task.analysisId);
					assert(saved);
					if (point === "before_detail") {
						const [notice] = await host.inbox.list(ownerId);
						assert(notice);
						notificationId = notice.notificationId;
						reportId = notice.reportId;
						assert(await host.inbox.report(ownerId, reportId));
						revoke();
						outcome = "stored_before_revocation";
					} else {
						assert.equal(saved.state.outcome?.status, "failed");
						assert.partialDeepStrictEqual(saved.state.outcome.error.detail, { code: "scope_denied" });
						assert.equal(saved.report, undefined);
						assert.equal(saved.decision, undefined);
						outcome = "scope_denied";
					}
				}
				assert(baseline);
				const exposed =
					(await host.inbox.list(ownerId)).length +
					(await host.inbox.history(ownerId)).length +
					(await host.inbox.pending(ownerId)).length +
					Number(!!(await host.inbox.get(ownerId, notificationId))) +
					Number(!!(await host.inbox.report(ownerId, reportId))) +
					Number(!!task && !!(await host.traceTask(ownerId, task.taskId)));
				assert.equal(await host.inbox.markRead(ownerId, notificationId), false);
				assert.equal(await host.inbox.unreadCount(ownerId), 0);
				assert.deepEqual(await host.subscriptions.list(ownerId), []);
				return { outcome, exposed, tasks: tasks.length };
			},
			options,
		);
		assert(baseline);
		const end = sample();
		const after = {
			http: end.http - baseline.http,
			files: end.files - baseline.files,
			model: end.model - baseline.model,
			exposed: result.exposed,
		};
		assert.deepEqual(after, { http: 0, files: 0, model: 0, exposed: 0 });
		return { point, baseline, after, tasks: result.tasks, outcome: result.outcome };
	} finally {
		reads.mock.restore();
		syncBuiltinESMExports();
	}
}
