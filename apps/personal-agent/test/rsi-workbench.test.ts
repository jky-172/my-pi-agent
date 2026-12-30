// The CLI controls consent. A real browser only reads the current project's redacted cards.
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { spawnExperiment } from "../scripts/experiment-child.ts";
import { isolated } from "../scripts/proactive-fixtures.ts";
import type { ImprovementRecords } from "../src/evolution/contracts.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { offlineHost } from "../src/web/offline.ts";
import { browser } from "./workbench-browser.ts";
import { until, workbenchSession } from "./workbench-host.ts";

test("local controls and read-only improvements across desktop, mobile and project switches", async () => {
	await isolated(async (dir) => {
		const host = offlineHost(["demo"]);
		const ids = await withAgent(
			dir,
			async (agent) => {
				await host.beforeResume(agent);
				const reports: string[] = [];
				for (const version of ["2.0.0", "1.1.0", "1.1.1"]) {
					const input = host.analysis("demo", `ui-${reports.length}`, "project-b", "example-sdk", version);
					assert(input);
					const { agent: _faux, ...staticInput } = input;
					const { taskId } = await agent.submitAnalysis(staticInput);
					const result = await agent.harness.waitForTask(taskId, context);
					assert.equal(result.state.outcome.status, "completed");
					reports.push(result.state.outcome.result.reportId);
				}
				return reports;
			},
			host,
		);
		const tab = await browser();
		const { child, closed, cleanup, stderr } = spawnExperiment("workbench.ts", [dir, "0"], () => {});
		try {
			assert(child.stdout && child.stdin);
			const ready = Promise.withResolvers<string>();
			createInterface({ input: child.stdout }).on("line", (line) => {
				const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(line);
				if (origin) ready.resolve(origin[0]);
			});
			const origin = await Promise.race([ready.promise, closed]);
			assert(origin, stderr());
			const session = await workbenchSession(origin);
			const read = async () => {
				const response = await fetch(`${origin}/api/evolution/project-b`);
				assert.equal(response.status, 200);
				return (await response.json()) as ImprovementRecords;
			};
			child.stdin.write("learn enable project-b\n");
			await until(async () => (await read()).enabled, "explicit opt-in");
			for (const id of ids) {
				const response = await fetch(`${origin}/api/reports/${id}/feedback`, {
					method: "POST",
					headers: { "Content-Type": "application/json", Origin: origin, "X-Workbench-Session": session },
					body: JSON.stringify({ feedbackType: "evidence", requestId: id, userComment: "hidden text" }),
				});
				assert.equal(response.status, 200);
			}
			await until(async () => (await read()).batches[0]?.status === "settled", "automatic batch");
			const initial = await read();
			child.stdin.write(`policy rehearse project-b 0 ${initial.batches[0].taskId} releaseOrder\n`);
			await until(async () => (await read()).policies.revision === 1, "lock drill");
			const version = (await read()).policies.versions[0].version;
			child.stdin.write(`policy shadow project-b 1 ${version} ${initial.signals[2].id}\n`);
			await until(async () => (await read()).policies.shadow === version, "shadow pair");
			child.stdin.write(`policy confirmDrill project-b 2 ${version}\n`);
			await until(async () => (await read()).policies.rehearsal === version, "confirm drill");
			await tab.size(1200, 850);
			await tab.open(origin);
			await tab.click("nav .evolution");
			await tab.wait("document.body.innerText.includes('缺少独立标签')");
			await tab.wait("document.body.innerText.includes('无待对账记录')");
			await tab.wait(
				"document.body.innerText.includes('最近一次独立验证') && document.body.innerText.includes('未运行') && document.body.innerText.includes('仅演练')",
			);
			await tab.wait(
				"document.body.innerText.includes('演练已确认') && document.body.innerText.includes('发布已关闭')",
			);
			assert.equal(await tab.evaluate("document.querySelectorAll('#content a.textLink').length"), 3);
			assert.equal(await tab.evaluate("document.querySelectorAll('#content button, #content input').length"), 0);
			assert.doesNotMatch(await tab.evaluate<string>("document.body.innerText"), /hidden text|parseLegacy|ownerId/);
			await tab.size(375, 810);
			await tab.wait("document.documentElement.scrollWidth <= innerWidth");
			await tab.fill("#projectId", "project-a");
			await tab.wait("document.body.innerText.includes('本地学习已关闭')");
			assert.equal(await tab.evaluate("document.querySelectorAll('#content a.textLink').length"), 0);
			const signal = (await read()).signals[0];
			child.stdin.write(`learn revoke project-b ${signal.id}\n`);
			await until(async () => (await read()).signals[0].status === "revoked", "revoke signal");
			await tab.fill("#projectId", "project-b");
			await tab.wait("document.body.innerText.includes('已撤销')");
			await tab.wait("document.body.innerText.includes('已隔离')");
			assert.equal(await tab.evaluate("document.querySelectorAll('#content a.textLink').length"), 2);
			assert.doesNotMatch(await tab.evaluate<string>("document.body.innerText"), /releaseOrder/);
			child.stdin.write("learn disable project-b\n");
			await until(async () => !(await read()).enabled, "disable learning");
			await tab.click("header button");
			await tab.wait("document.body.innerText.includes('本地学习已关闭')");
			assert(tab.requests.every((path) => path.startsWith("GET ")));
			assert.deepEqual(tab.errors, []);
			child.stdin.write("stop\n");
			await closed;
			assert.equal(child.exitCode, 0, stderr());
		} finally {
			await cleanup();
			await tab.close();
		}
	});
});
