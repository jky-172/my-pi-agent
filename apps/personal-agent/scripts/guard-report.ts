// Preserve the plan before starting. Each completed trial updates its own run's report, including failures.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { arch, release, type } from "node:os";
import { join } from "node:path";
import { baseline } from "./check-durable-baseline.ts";
import { plan, runTrial, type Trial } from "./guard-experiment.ts";

const rounds = Number(process.argv[2] ?? 3);
assert(Number.isSafeInteger(rounds) && rounds > 0, "请提供正整数轮数");
const started = new Date().toISOString();
const environment = {
	...baseline,
	started,
	os: `${type()} ${release()} ${arch()}`,
	sqlite: process.versions.sqlite,
	termination: process.platform === "win32" ? "Windows child.kill('SIGKILL') 强制终止" : "SIGKILL",
	rounds,
};
const directory = join(import.meta.dirname, "../experiments/guard", started.replaceAll(":", "-"));
mkdirSync(directory, { recursive: true });
console.log(directory);
const trials = plan(rounds);
save();
for (const trial of trials) {
	await runTrial(trial);
	console.log(trial.id, trial.status, trial.error ?? "");
	if (trial.status !== "passed") process.exitCode = 1;
	save();
}

function handoff(trial: Trial) {
	const kill = trial.events.find((e) => e.kind === "kill_requested");
	const exit = trial.events.find((e) => e.kind === "process_exited" && e.releaseId === kill?.releaseId);
	if (!exit) return {};
	const guard = trial.events.find((e) => e.kind === "guard_acquired" && e.seq > exit.seq);
	const ready = trial.events.find((e) => e.kind === "harness_ready" && e.releaseId === guard?.releaseId);
	return { winner: guard?.releaseId, guardMs: guard && guard.ms - exit.ms, readyMs: ready && ready.ms - exit.ms };
}

function summarize(values: number[]) {
	const sorted = values.toSorted((a, b) => a - b);
	const n = values.length;
	if (n < 20) return { n };
	return {
		n,
		mean: values.reduce((a, b) => a + b, 0) / n,
		p50: sorted[Math.ceil(n * 0.5) - 1],
		p95: sorted[Math.ceil(n * 0.95) - 1],
		max: sorted[n - 1],
	};
}

function save() {
	const events = trials.flatMap((trial) => trial.events);
	const checks = trials.flatMap((trial) => trial.checks);
	const races = trials.filter((trial) => trial.scenario === "D");
	const successes = races.filter((trial) => trial.status === "passed").length;
	const rows = trials.map((trial) => ({
		id: trial.id,
		status: trial.status,
		acquire: trial.events.flatMap((e) => (e.kind === "guard_acquired" ? (e.elapsedMs ?? []) : [])),
		reject: trial.events.flatMap((e) => (e.kind === "guard_rejected" ? (e.elapsedMs ?? []) : [])),
		...handoff(trial),
	}));
	const raceRows = rows.filter((row) => row.id.startsWith("D-"));
	const metrics = {
		"正常启动次数（完成业务提交）": events.filter((e) => e.kind === "business_committed").length,
		重复启动拒绝次数: events.filter((e) => e.kind === "guard_rejected").length,
		强制终止次数: trials.filter(({ events }) =>
			events.some(
				(e) =>
					e.kind === "kill_requested" &&
					events.some(
						(end) => end.kind === "process_exited" && end.releaseId === e.releaseId && end.signal === "SIGKILL",
					),
			),
		).length,
		竞争接管计划轮数: rounds,
		竞争尝试轮数: races.filter((t) => t.events.filter((e) => e.kind === "guard_acquiring").length === 3).length,
		成功接管次数: successes,
		接管失败次数: races.filter((t) => t.status === "failed").length,
		未完成竞争轮数: races.filter((t) => t.status === "pending").length,
		双持有轮数: races.filter((t) => t.events.filter((e) => e.kind === "guard_acquired").length > 2).length,
		"双写次数（D 中两位竞争者均提交）": races.filter(
			(t) => t.events.filter((e) => e.kind === "business_committed").length > 2,
		).length,
		重复业务记录数: checks.reduce((n, c) => n + c.duplicates, 0),
		遗漏业务记录数: checks.reduce((n, c) => n + c.missing, 0),
		数据完整性检查通过次数: checks.filter((c) => c.passed).length,
		超时次数: events.filter((e) => e.kind === "timeout").length,
	};
	const times = {
		获取守卫: summarize(rows.flatMap((row) => row.acquire)),
		拒绝启动: summarize(rows.flatMap((row) => row.reject)),
		"D 退出至守卫": summarize(raceRows.flatMap((row) => row.guardMs ?? [])),
		"D 退出至 Harness": summarize(raceRows.flatMap((row) => row.readyMs ?? [])),
	};
	const updated = new Date().toISOString();
	const complete = trials.every((t) => t.status === "passed");
	const result = { environment, updated, complete, successRate: successes / rounds, metrics, times, rows, trials };
	writeFileSync(join(directory, "results.json"), `${JSON.stringify(result, null, 2)}\n`);
	const ms = (value?: number) => value?.toFixed(3) ?? "—";
	const lines = [
		"# 单实例与强制终止接管",
		"",
		`${started} 至 ${updated}，${environment.os}，Node ${baseline.node}，SQLite ${environment.sqlite}，Durable ${baseline.durable}。强杀使用 ${environment.termination}。`,
		"",
		`Git HEAD \`${baseline.commit}\`，Durable 源码树 \`${baseline.tree}\`，加载 \`${baseline.entry}\`。HEAD 不含未提交的应用改动。`,
		"",
		`竞争接管成功率 **${successes}/${rounds}**。仅 D 计入分母。须确认旧进程退出、唯一胜者开库、败者开库前退出且重开核对旧数据和唯一新增记录通过。未完成和失败保留。`,
		"",
		"| 指标 | 实测 |",
		"|---|---:|",
		...Object.entries(metrics).map(([name, n]) => `| ${name} | ${n} |`),
		"",
		"进程计数覆盖 A–G 的实验子进程，不含父进程的复查。重复和遗漏按已核对的事件、报告及提醒分别计数。未核对不能视为完整。",
		"",
		"## 耗时（毫秒）",
		"",
		"子进程从解析目录前计至获取返回或忙错误清理完成。父进程从旧进程 exit 计至收到胜者对应 IPC，含拉起、加载和屏障。均使用 performance.now()。不足 20 个样本只列逐轮值，分位数取最近秩。",
		"",
		"| 指标 | n | 平均 | P50 | P95 | 最大 |",
		"|---|---:|---:|---:|---:|---:|",
		...Object.entries(times).map(
			([name, t]) => `| ${name} | ${t.n} | ${ms(t.mean)} | ${ms(t.p50)} | ${ms(t.p95)} | ${ms(t.max)} |`,
		),
		"",
		"| 实验 | 状态 | 获取（按顺序） | 拒绝 | 强杀后胜者 | 至守卫 | 至 Harness |",
		"|---|---|---|---|---|---:|---:|",
		...rows.map(
			(r) =>
				`| ${r.id} | ${r.status} | ${r.acquire.map(ms).join(" / ")} | ${r.reject.map(ms).join(" / ")} | ${r.winner ?? ""} | ${ms(r.guardMs)} | ${ms(r.readyMs)} |`,
		),
		"",
		...trials.flatMap((t) => (t.error ? [`### ${t.id}`, "", "~~~", t.error, "~~~", ""] : [])),
		complete
			? "本批次未观察到双持有、失败者开库或数据不一致。实验仅覆盖本机临时目录和已提交的固定输入。"
			: "存在未通过或未完成的实验，不能据此验收。",
		"仅支持遵守相同入口的本机服务。绕过守卫、替换文件和不可靠的网络文件锁可能导致双写。未验证断电、分布式互斥或外部副作用去重。详见[实验方法](../README.md)和[原始记录](results.json)。",
		"",
	];
	writeFileSync(join(directory, "report.md"), lines.join("\n"));
}
