// Exercise the workbench and manual CLI entry points in independent Node processes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { spawnExperiment } from "../scripts/experiment-child.ts";
import { isolated } from "../scripts/proactive-fixtures.ts";
import type { ChatReply, ChatRequest, Report, TaskSummary } from "../src/web/contracts.ts";
import { until, workbenchSession } from "./workbench-host.ts";

type Client = { origin: string; sessionId: string };

test("a stopped workbench rejects manual creation and reopens the same task and report", async () => {
	await isolated(async (directory) => {
		const saved = await withCli(directory, async (client) => {
			const reply = await request<ChatReply>(client, "chat", {
				requestId: "cli",
				projectId: "project-b",
				message: "分析 example-sdk 升级到 2.0.0 的影响",
			});
			assert(reply.kind === "task");
			const path = `tasks/${reply.taskId}`;
			await until(async () => (await request<TaskSummary>(client, path)).terminal, "CLI analysis");
			const task = await request<TaskSummary>(client, path);
			assert.equal(task.status, "completed");
			assert(task.reportId);
			const report = await request<Report>(client, `reports/${task.reportId}`);
			assert.equal(report.taskId, reply.taskId);
			assert.equal(report.impact, "affected");
			return { task, report, sessionId: client.sessionId };
		});
		// The lock is free and no subscription exists. Only the workbench registration protects this directory.
		const snapshots = join(directory, "snapshots");
		const before = readdirSync(snapshots).sort();
		const denied = createManualAnalysis(directory);
		assert.equal(denied.status, 1);
		assert.match(denied.stderr, /scope_denied/);
		assert.match(denied.stderr, /workbench_host_required/);
		assert.equal(denied.stdout, "");
		assert.deepEqual(readdirSync(snapshots).sort(), before);
		await withCli(directory, async (client) => {
			assert.equal(client.sessionId, saved.sessionId);
			assert.deepEqual(await request(client, "tasks"), [saved.task]);
			assert.deepEqual(await request(client, `tasks/${saved.task.taskId}`), saved.task);
			assert.deepEqual(await request(client, `reports/${saved.report.reportId}`), saved.report);
		});
	});
});

test("manual creation still accepts the same project and reuses the request in a manual directory", async () => {
	await isolated(async (directory) => {
		const created = createManualAnalysis(directory);
		assert.equal(created.status, 0, created.stderr);
		assert.match(created.stdout, /"taskId":\s*[1-9]\d*/);
		const retry = createManualAnalysis(directory);
		assert.equal(retry.status, 0, retry.stderr);
		assert.deepEqual(JSON.parse(retry.stdout), JSON.parse(created.stdout));
	});
});

function createManualAnalysis(directory: string) {
	const cli = join(import.meta.dirname, "../scripts/analysis.ts");
	const args = ["--conditions=source", cli, directory, "create", "mixed-case", "direct"];
	const result = spawnSync(process.execPath, args, {
		encoding: "utf8",
		timeout: 20000,
		windowsHide: true,
	});
	assert.ifError(result.error);
	return result;
}

async function withCli<T>(directory: string, use: (client: Client) => Promise<T>) {
	let timedOut = false;
	const { child, closed, stderr, cleanup } = spawnExperiment("workbench.ts", [directory, "0"], () => {
		timedOut = true;
	});
	try {
		assert(child.stdout && child.stdin);
		const ready = Promise.withResolvers<string>();
		createInterface({ input: child.stdout }).on("line", (line) => {
			const url = /http:\/\/127\.0\.0\.1:[1-9]\d*\b/.exec(line);
			if (url) ready.resolve(url[0]);
		});
		const origin = await Promise.race([ready.promise, closed]);
		assert(origin, `CLI closed before listening: ${stderr()}`);
		const result = await use({ origin, sessionId: await workbenchSession(origin) });
		assert.equal(child.exitCode, null, stderr());
		assert.equal(child.signalCode, null, stderr());
		child.stdin.write("stop\n");
		await closed;
		assert(!timedOut, "CLI timed out");
		assert.equal(child.exitCode, 0, stderr());
		return result;
	} finally {
		await cleanup();
	}
}

async function request<T>({ origin, sessionId }: Client, path: string, input?: ChatRequest) {
	const response = await fetch(`${origin}/api/${path}`, {
		signal: AbortSignal.timeout(5000),
		...(input && {
			method: "POST",
			headers: { Origin: origin, "Content-Type": "application/json", "X-Workbench-Session": sessionId },
			body: JSON.stringify(input),
		}),
	});
	assert.equal(response.status, 200, path);
	return (await response.json()) as T;
}
