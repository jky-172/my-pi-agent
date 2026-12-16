// The test client can disappear without stopping the guarded service.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { runService } from "../src/runtime/startup.ts";
import type { WorkbenchHost } from "../src/web/offline.ts";
import { listenWorkbench } from "../src/web/server.ts";

export async function workbenchSession(origin: string) {
	const response = await fetch(`${origin}/api/projects`);
	assert.equal(response.status, 200);
	await response.json();
	const sessionId = response.headers.get("X-Workbench-Session");
	assert(sessionId);
	return sessionId;
}

export async function start(directory: string, host: WorkbenchHost, port = 0) {
	const ready = Promise.withResolvers<{ origin: string; sessionId: string }>();
	const stop = Promise.withResolvers<void>();
	const commits = new Map<number, number>();
	const done = runService(
		directory,
		async (agent) => {
			const web = await listenWorkbench(agent, host, "demo", port);
			try {
				ready.resolve({ origin: web.origin, sessionId: await workbenchSession(web.origin) });
				await stop.promise;
			} finally {
				await web.close();
			}
		},
		{
			...host,
			onTrace(event) {
				if ((event.phase === "finalize" && event.kind === "committed") || event.kind === "failed")
					commits.set(event.taskId, Date.now());
			},
		},
	);
	done.catch(ready.reject);
	const { origin, sessionId } = await ready.promise;
	async function request<T>(path: string, data?: unknown, status = 200): Promise<T> {
		const response = await fetch(`${origin}/api/${path}`, {
			headers: { Origin: origin, "X-Workbench-Session": sessionId, "Content-Type": "application/json" },
			...(data !== undefined && { method: "POST", body: JSON.stringify(data) }),
		});
		const result = await response.text();
		assert.equal(response.status, status, `${path} · ${result.slice(0, 200)}`);
		assert.equal(response.headers.get("cache-control"), "no-store");
		return JSON.parse(result);
	}
	return {
		origin,
		sessionId,
		request,
		commits,
		async close() {
			stop.resolve();
			await done;
		},
	};
}

export async function until(condition: () => Promise<boolean> | boolean, description: string, timeout = 12000) {
	const end = Date.now() + timeout;
	while (!(await condition())) {
		if (Date.now() >= end) assert.fail(`Timeout: ${description}`);
		await delay(30);
	}
}
