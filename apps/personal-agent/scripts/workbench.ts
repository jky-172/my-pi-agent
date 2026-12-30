// Local offline demo. Only the terminal operator can change the simulated upstream.
import { createInterface } from "node:readline";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { type Agent, runService } from "../src/runtime/startup.ts";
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
let active: Agent | undefined;
let commands = Promise.resolve();
input.on("line", (line) => {
	const command = line.trim();
	if (command === "stop") return stop();
	if (command.startsWith("learn ") || command.startsWith("policy ")) {
		const agent = active;
		if (!agent || shutdown.signal.aborted) return console.log("工作台暂不可用。");
		commands = commands
			.then(() => (command.startsWith("policy ") ? reviewPolicy(agent, command) : learning(agent, command)))
			.catch(() => {
				console.error("操作未提交，请核对项目、权限、修订号和来源。");
			});
		return;
	}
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
			active = agent;
			try {
				console.log(`Personal Agent · ${web.origin} · 固定开发样例 / Faux，每次响应延时 650 ms`);
				console.log(
					"确认订阅后依次输入 release（移除）、breaking（破坏性变更）、review（弱证据），每次等检查结束再继续。输入 stop 正常关闭。",
				);
				console.log("模拟源仅保留在本进程中。重启后可重新输入，已接收的任务和报告保留，重复发布按原 ID 去重。");
				console.log("本地学习默认关闭。输入 learn status project-b 查看状态和操作。");
				console.log("输入 policy status project-b 查看版本和回滚演练。真实发布已关闭。");
				const stopped = new Promise<void>((resolve) => {
					if (shutdown.signal.aborted) resolve();
					else shutdown.signal.addEventListener("abort", () => resolve(), { once: true });
				});
				const end = await Promise.race([stopped, agent.harness.closed]);
				if (end?.kind === "failed") throw end.error;
			} finally {
				active = undefined;
				await commands;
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

// Only the local operator can change consent. The browser only reads the audit view.
async function learning(agent: Agent, command: string) {
	const [, kind, project, signalId, extra] = command.split(/\s+/);
	const registration = host.projects().find((item) => item.projectId === project);
	if (!registration || extra || (kind === "revoke") !== !!signalId) throw new Error("invalid_learning_command");
	const scope = host.scope("demo", project, registration.packageName);
	const records = await agent.evolution.records(scope);
	if (!records) throw new Error("scope_denied");
	if (kind === "status") {
		console.log(project, records.enabled ? "学习已启用" : "学习已关闭", "M0 · 仅本地回放");
		for (const item of records.signals) console.log(item.id, item.status, item.reportId ?? "");
		console.log(`learn enable ${project} | learn disable ${project} | learn revoke ${project} <信号编号>`);
		return;
	}
	const result = await agent.evolution.settings(scope, {
		kind,
		revision: records.revision,
		...(signalId && { signalId }),
	});
	if (!result) throw new Error("scope_denied");
	console.log(project, kind === "revoke" ? "信号已撤销" : result.enabled ? "学习已启用" : "学习已关闭");
}

// The demo has no independent custodian. It can only confirm an explicitly marked drill.
async function reviewPolicy(agent: Agent, line: string) {
	const [, kind, project, revisionText, id, arg, extra] = line.split(/\s+/);
	const registration = host.projects().find((item) => item.projectId === project);
	if (!registration || extra) throw new Error("invalid_policy_command");
	const scope = host.scope("demo", project, registration.packageName);
	if (kind === "status" && !revisionText) {
		const records = await agent.evolution.records(scope);
		if (!records) throw new Error("scope_denied");
		console.log(JSON.stringify(records.policies));
		for (const batch of records.batches) for (const trial of batch.trials) console.log(batch.taskId, trial.action);
		console.log(
			`policy rehearse ${project} <修订号> <批次号> <动作> | policy shadow ${project} <修订号> <版本摘要> <另一信号编号>`,
		);
		console.log(`policy confirmDrill|reject|rollback ${project} <修订号> <版本摘要>`);
		return;
	}
	if (
		!revisionText ||
		!/^\d+$/.test(revisionText) ||
		!id ||
		!["rehearse", "shadow", "confirmDrill", "reject", "rollback"].includes(kind) ||
		!!arg !== (kind === "rehearse" || kind === "shadow")
	)
		throw new Error("invalid_policy_command");
	const revision = Number(revisionText);
	const command =
		kind === "rehearse"
			? { kind, revision, taskId: Number(id), action: arg }
			: {
					kind,
					revision,
					version: id,
					...(kind === "shadow" && { signalId: arg }),
					...(kind === "rollback" && { reason: "manual" }),
				};
	const result = await agent.evolution.govern(scope, command);
	if (!result) throw new Error("scope_denied");
	console.log(JSON.stringify(result));
}
