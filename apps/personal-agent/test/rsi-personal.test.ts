// Real reports, commits and snapshots. No provider or external transport is configured.
import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { isolated, localHost } from "../scripts/proactive-fixtures.ts";
import { demoRequest, freezeInput, snapshotPath } from "../src/analysis/snapshots.ts";
import { save } from "../src/analysis/store.ts";
import { Evolution, lifetimeMs, scopeKey } from "../src/evolution/registry.ts";
import { type Agent, withAgent } from "../src/runtime/startup.ts";
import { readProject } from "../src/tools/project.ts";
import { offlineHost, type WorkbenchHost } from "../src/web/offline.ts";
import { listenWorkbench } from "../src/web/server.ts";
import { workbenchSession } from "./workbench-host.ts";

const pkg = "example-sdk";
const note = { feedbackType: "false_negative", userComment: "private raw feedback", requestId: "one" };

async function report(
	agent: Agent,
	host: WorkbenchHost,
	request: string,
	version: string,
	owner = "demo",
	project = "project-b",
) {
	const input = host.analysis(owner, request, project, pkg, version);
	assert(input);
	const { agent: _model, ...staticInput } = input;
	const { taskId } = await agent.submitAnalysis(staticInput);
	const done = await agent.harness.waitForTask(taskId, context);
	assert.equal(done.state.outcome.status, "completed");
	return done.state.outcome.result.reportId;
}

test("opt-in, deduplication, automatic idle admission, redaction and isolation across two users and projects", async () => {
	await isolated(async (dir) => {
		const host = offlineHost(["demo", "second"]);
		const scope = host.scope;
		const now = Date.now();
		await withAgent(
			dir,
			async (agent) => {
				await host.beforeResume(agent);
				const mine = scope("demo", "project-b", pkg);
				const other = scope("second", "project-b", pkg);
				const project = scope("demo", "project-a", pkg);
				const learning = agent.evolution;
				const id = await report(agent, host, "base", "2.0.0");
				assert.equal((await learning.records(mine))?.enabled, false);
				await agent.feedback.submit("demo", id, { ...note, requestId: "before" });
				assert.equal((await learning.records(mine))?.signals.length, 0);
				assert.deepEqual(await learning.settings(mine, { kind: "enable", revision: 0 }), {
					enabled: true,
					revision: 1,
				});
				await assert.rejects(learning.settings(mine, { kind: "disable", revision: 0 }), /evolution_revision/);
				await assert.rejects(
					learning.settings(mine, { kind: "enable", revision: 1, ownerId: "second" }),
					/invalid_evolution/,
				);
				const listener = await listenWorkbench(agent, host, "demo", 0);
				const second = await listenWorkbench(agent, host, "second", 0);
				try {
					const endpoint = "/api/evolution/project-b";
					const session = await workbenchSession(listener.origin);
					const headers = {
						Origin: listener.origin,
						"Content-Type": "application/json",
						"X-Workbench-Session": session,
					};
					const write = (path: string, data: unknown) =>
						fetch(listener.origin + path, { method: "POST", headers, body: JSON.stringify(data) });
					assert.equal((await write(endpoint, { kind: "enable" })).status, 400);
					assert.equal((await fetch(`${listener.origin}${endpoint}?ownerId=second`)).status, 404);
					const post = (reportId: string, requestId: string) =>
						write(`/api/reports/${reportId}/feedback`, { ...note, requestId });
					const replies = await Promise.all([post(id, "one"), post(id, "one"), post(id, "two")]);
					assert(replies.every((reply) => reply.status === 200));
					const repeated = await report(agent, host, "repeat", "2.0.0");
					await post(repeated, "duplicate-event");
					const secondId = await report(agent, host, "other", "2.0.0", "second");
					await agent.feedback.submit("second", secondId, note);
					const projectId = await report(agent, host, "project", "2.0.0", "demo", "project-a");
					await agent.feedback.submit("demo", projectId, { ...note, requestId: "project" });
					await agent.scheduler.tick();
					const initial = await learning.records(mine);
					assert(initial);
					assert.equal(initial.signals.length, 1);
					assert.equal(initial.batches.length, 0);
					assert.equal((await learning.records(project))?.signals.length, 0);
					assert.equal((await learning.records(other))?.signals.length, 0);
					assert.deepEqual(await (await fetch(second.origin + endpoint)).json(), await learning.records(other));
					const next = await report(agent, host, "next", "1.1.0");
					await post(next, "fresh");
					await Promise.all([agent.scheduler.tick(), agent.scheduler.tick()]);
					const key = scopeKey(mine);
					const pending = await agent.harness.snapshot(Evolution, key, context);
					assert(pending && pending.batches.length === 1);
					const done = await agent.harness.waitForTask(pending.batches[0].taskId, context);
					assert.equal(done.state.outcome.status, "completed");
					const visible = await learning.records(mine);
					assert(visible);
					const [batch] = visible.batches;
					assert.equal(batch.reason, "no_independent_labels");
					assert.equal(batch.optimizer, "M0");
					assert.equal(batch.trials[0].action, "releaseOrder");
					assert.equal(batch.microCny + batch.modelRequests + batch.externalRuns, 0);
					const response = await fetch(listener.origin + endpoint);
					assert.equal(response.headers.get("cache-control"), "no-store");
					const text = await response.text();
					assert.doesNotMatch(text, /private raw feedback|parseLegacy|snapshot|ownerId|src\/index|Removed/);
					assert.doesNotMatch(JSON.stringify(pending), /private raw feedback|parseLegacy|src\/index|Removed/);
					assert.deepEqual(JSON.parse(text).batches[0].trials, batch.trials);
					assert.deepEqual(await agent.subscriptions.list("demo"), []);
					assert.deepEqual(await agent.inbox.list("demo"), []);
					const authorized = host.tools.authorize;
					host.tools.authorize = (input) => authorized(input) && input.targetVersion !== "2.0.0";
					const unavailable = await learning.records(mine);
					assert.equal(unavailable?.batches[0].reason, "source_unavailable");
					assert.deepEqual(unavailable?.batches[0].trials, []);
					assert.equal(unavailable?.signals[0].reportId, undefined);
					host.tools.authorize = () => false;
					assert.equal((await fetch(listener.origin + endpoint)).status, 404);
					host.tools.authorize = authorized;
					const signalId = visible.signals[0].id;
					await assert.rejects(
						learning.settings(other, { kind: "revoke", revision: 0, signalId }),
						/signal_denied/,
					);
					await learning.settings(mine, { kind: "revoke", revision: 1, signalId });
					assert.equal((await learning.records(mine))?.batches[0].reason, "revoked");
					assert.equal((await agent.feedback.list("demo", id))?.length, 3);
					await learning.settings(mine, { kind: "disable", revision: 2 });
					await learning.settings(mine, { kind: "enable", revision: 3 });
					assert((await learning.records(mine))?.signals.every((signal) => signal.status === "revoked"));
				} finally {
					await Promise.all([listener.close(), second.close()]);
				}
			},
			{ ...host, scheduler: { now: () => now } },
		);
		const reopened = offlineHost(["demo", "second"]);
		await withAgent(
			dir,
			async (agent) => {
				await reopened.beforeResume(agent);
				const records = await agent.evolution.records(reopened.scope("demo", "project-b", pkg));
				assert.equal(records?.batches.length, 1);
				assert.deepEqual(records?.batches[0].trials, []);
				assert.equal(records?.revision, 4);
			},
			reopened,
		);
	});
});

test("a report losing access before admission does not consume another report's slot", async () => {
	await isolated(async (dir) => {
		const host = offlineHost(["demo"]);
		await withAgent(
			dir,
			async (agent) => {
				await host.beforeResume(agent);
				const mine = host.scope("demo", "project-b", pkg);
				await agent.evolution.settings(mine, { kind: "enable", revision: 0 });
				for (const version of ["2.0.0", "1.1.0"]) {
					const requestId = version.replaceAll(".", "-");
					const id = await report(agent, host, requestId, version);
					await agent.feedback.submit("demo", id, { ...note, requestId });
				}
				const authorized = host.tools.authorize;
				host.tools.authorize = (scope) => authorized(scope) && scope.targetVersion !== "2.0.0";
				await agent.scheduler.tick();
				assert.deepEqual((await agent.evolution.records(mine))?.batches, []);
				const id = await report(agent, host, "third", "1.1.1");
				await agent.feedback.submit("demo", id, { ...note, feedbackType: "false_positive" });
				await agent.scheduler.tick();
				const saved = await agent.harness.snapshot(Evolution, scopeKey(mine), context);
				assert(saved && saved.batches.length === 1);
				assert.deepEqual(
					saved.signals.map((item) => item.batch),
					[null, 0, 0],
				);
				await agent.harness.waitForTask(saved.batches[0].taskId, context);
				const records = await agent.evolution.records(mine);
				assert.deepEqual(
					records?.batches[0].trials.map((trial) => [trial.supporting, trial.opposing]),
					[[1, 1]],
				);
			},
			host,
		);
	});
});

test("offline M0 finds lexical require calls, excludes shadows, expires exactly at 30 days and isolates missing snapshots", async () => {
	await isolated(async (dir) => {
		const { clock, options, calls } = localHost();
		await withAgent(
			dir,
			async (agent) => {
				const base = freezeInput(dir, demoRequest("first"));
				const project = readProject(dir, base);
				project.files[0].source =
					'const { parse: read } = require("example-sdk/legacy");\nread(data);\nfunction f(read){read()}';
				const projectSnapshotRef = save(dir, JSON.stringify(project));
				const scope = { ...base, projectSnapshotRef };
				await agent.evolution.settings(scope, { kind: "enable", revision: 0 });
				const second = freezeInput(dir, {
					...demoRequest("second"),
					targetVersion: "1.1.0",
					releaseIds: ["symbol"],
				});
				for (const item of [base, second]) {
					const { taskId } = await agent.submitAnalysis({ ...item, projectSnapshotRef });
					await agent.harness.waitForTask(taskId, context);
					await agent.feedback.submit("demo", `report-${taskId}`, { ...note, requestId: item.analysisId });
					clock.now++;
				}
				await agent.scheduler.tick();
				const saved = await agent.harness.snapshot(Evolution, scopeKey(scope), context);
				assert(saved && saved.batches.length === 1);
				await agent.harness.waitForTask(saved.batches[0].taskId, context);
				const records = await agent.evolution.records(scope);
				assert(records);
				assert.deepEqual(
					records.batches[0].trials.map((row) => [row.action, row.addedCalls]),
					[["commonJsCalls", 2]],
				);
				assert.deepEqual(calls, { http: 0, model: 0 });
				clock.now = records.signals[0].createdAt + lifetimeMs - 1;
				assert.equal((await agent.evolution.records(scope))?.signals[0].status, "available");
				clock.now++;
				unlinkSync(snapshotPath(dir, second.releaseSnapshotRefs[0]));
				const invalid = await agent.evolution.records(scope);
				assert.deepEqual(
					invalid?.signals.map((row) => row.status),
					["expired", "replay_missing"],
				);
				assert.deepEqual(invalid?.batches[0].trials, []);
				assert(invalid?.signals.every((row) => !row.reportId));
			},
			options,
		);
	});
});
