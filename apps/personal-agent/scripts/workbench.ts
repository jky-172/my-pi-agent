// Local offline demo. Only the terminal operator can change the simulated upstream.
import { createInterface } from "node:readline";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { runService } from "../src/runtime/startup.ts";
import { AnalysisError } from "../src/tools/protocol.ts";
import { offlineHost } from "../src/web/offline.ts";
import { listenWorkbench } from "../src/web/server.ts";
import { breaking, published } from "./proactive-fixtures.ts";

const directory = process.argv[2] ?? ".artifacts/workbench";
const port = Number(process.argv[3] ?? 4317);
const shutdown = new AbortController();
const stop = () => shutdown.abort();
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const signals: NodeJS.Signals[] = process.platform === "win32" ? ["SIGINT", "SIGBREAK"] : ["SIGINT", "SIGTERM"];
for (const signal of signals) process.on(signal, stop);
input.on("SIGINT", stop);
const host = offlineHost(["demo"], 650);
input.on("line", (line) => {
	const command = line.trim();
	if (command === "stop") return stop();
	const at = Date.now();
	const item =
		command === "release"
			? published(at)
			: command === "review"
				? published(at, "symbol")
				: command === "breaking"
					? breaking(at)
					: undefined;
	if (!item) return console.log("输入 release、breaking、review 或 stop。");
	if (host.feed.some((r) => r.id === item.id)) return console.log(`${item.tag_name} 已在本次模拟源中，不会新增发布。`);
	host.feed.push(item);
	console.log(`本地上游已包含 ${item.tag_name}，等待订阅定时检查。`);
});

try {
	await runService(
		directory,
		async (agent) => {
			const web = await listenWorkbench(agent, host, "demo", port);
			try {
				console.log(`Personal Agent · ${web.origin} · 固定开发样例 / Faux，每次响应延时 650 ms`);
				console.log(
					"确认订阅后依次输入 release（移除）、breaking（破坏性变更）、review（弱证据），每次等检查结束再继续。输入 stop 正常关闭。",
				);
				console.log("模拟源仅保留在本进程中。重启后可重新输入，已接收的任务和报告保留，重复发布按原 ID 去重。");
				const stopped = new Promise<void>((resolve) => {
					if (shutdown.signal.aborted) resolve();
					else shutdown.signal.addEventListener("abort", () => resolve(), { once: true });
				});
				const end = await Promise.race([stopped, agent.harness.closed]);
				if (end?.kind === "failed") throw end.error;
			} finally {
				await web.close();
			}
		},
		{
			...host,
			signal: shutdown.signal,
			onTrace(event) {
				// Give the terminal operator a completion signal even when every browser tab is closed.
				if (event.ownerId !== "demo") return;
				if (event.kind === "committed" && event.phase === "finalize")
					console.log(`任务 #${event.taskId} 已提交报告（${event.impact}），可在「最近任务」核对证据与提醒决策。`);
				if (event.kind === "failed") console.log(`任务 #${event.taskId} 失败，请查看「运行详情」。`);
			},
		},
	);
} catch (error) {
	if (!shutdown.signal.aborted || error !== shutdown.signal.reason) {
		console.error(
			error instanceof InstanceBusyError
				? "已有实例占用此目录。"
				: error instanceof AnalysisError && error.message === "workbench_directory_required"
					? "该目录含其他宿主的数据，请指定独立工作台目录。"
					: error instanceof Error && "code" in error && error.code === "EADDRINUSE"
						? `端口 ${port} 已占用，请换用其他端口，或传 0 自动分配。`
						: "工作台启动或运行失败，请检查目录和端口。",
		);
		process.exitCode = 1;
	}
} finally {
	input.close();
	for (const signal of signals) process.off(signal, stop);
}
if (process.platform === "win32" && process.stdin.isTTY) process.exit();
