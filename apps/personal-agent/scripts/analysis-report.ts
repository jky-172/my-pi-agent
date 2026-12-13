// Keep the complete plan and update it after every trial, including failures and unhit boundaries.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { arch, release, type } from "node:os";
import { join } from "node:path";
import { plan, runTrial, type Trial } from "./analysis-experiment.ts";
import { baseline } from "./check-durable-baseline.ts";

const pairs = Number(process.argv[2] ?? 1);
assert(Number.isSafeInteger(pairs) && pairs > 0, "请传入正整数对照轮数");
const started = new Date().toISOString();
const directory = join(import.meta.dirname, "../experiments/analysis", started.replaceAll(":", "-"));
const environment = {
	...baseline,
	started,
	os: `${type()} ${release()} ${arch()}`,
	sqlite: process.versions.sqlite,
	pairs,
};
const trials = plan(pairs);
mkdirSync(directory, { recursive: true });
console.log(directory);
save();
for (const [index, trial] of trials.entries()) {
	await runTrial(trial);
	if (trial.kind === "checkpoint" && trial.final) {
		const fromStart = trials[index - 1].final;
		try {
			assert(fromStart, "Missing paired baseline");
			assert.deepEqual(trial.final.input, fromStart.input);
			assert.deepEqual(trial.final.evidence, fromStart.evidence);
			assert.deepEqual(trial.final.report?.impact, fromStart.report?.impact);
		} catch (error) {
			trial.status = "failed";
			trial.error ??= String(error);
		}
	}
	console.log(trial.id, trial.status, trial.error ?? "");
	if (trial.status !== "passed") process.exitCode = 1;
	save();
}

function summarize(t: Trial) {
	const attempts = t.attempts;
	const targeted = attempts.filter((a) => a.target);
	const last = attempts.at(-1);
	const count = (phase: string) => t.phases.filter((p) => p === phase).length;
	return {
		id: t.id,
		status: t.status,
		kind: t.kind,
		plannedStops: t.faults.length,
		hits: targeted.filter((a) => a.boundaryMatched && a.exit?.signal === "SIGKILL" && !a.timedOut).length,
		missed: targeted.filter((a) => !a.boundaryMatched).length,
		timeouts: attempts.filter((a) => a.timedOut).length,
		dependencies: count("read_dependency"),
		releases: count("load_releases"),
		extractions: count("extract_changes"),
		usages: count("find_usage"),
		repeated: t.phases.length - new Set(t.phases).size,
		reused: t.reused.length,
		lost: t.lost.length,
		tasks: t.tasks,
		reports: t.reports,
		lastProcessMs: last?.message?.kind === "finished" ? last.ms : undefined,
	};
}

function save() {
	const rows = trials.map(summarize);
	const core = rows.filter((row) => row.kind !== "restart" && row.kind !== "checkpoint");
	const groups = Object.entries(Object.groupBy(core, (row) => row.kind)).map(([kind, items]) => {
		const passed = items.filter((row) => row.status === "passed").length;
		const failed = items.filter((row) => row.status === "failed").length;
		return {
			kind,
			planned: items.length,
			executed: passed + failed,
			passed,
			failed,
			pending: items.length - passed - failed,
		};
	});
	const recoveries = core.filter((row) => row.kind === "recovery");
	const metrics = {
		计划故障实验数: recoveries.length,
		实际执行实验数: recoveries.filter((r) => r.status !== "pending").length,
		成功恢复数: recoveries.filter((r) => r.status === "passed").length,
		恢复失败数: recoveries.filter((r) => r.status === "failed").length,
		未完成恢复数: recoveries.filter((r) => r.status === "pending").length,
		计划强杀次数: recoveries.reduce((n, r) => n + r.plannedStops, 0),
		命中并强杀次数: recoveries.reduce((n, r) => n + r.hits, 0),
		未命中故障点次数: core.reduce((n, r) => n + r.missed, 0),
		超时次数: core.reduce((n, r) => n + r.timeouts, 0),
		重复任务数: core.reduce((n, r) => n + Math.max(0, (r.tasks ?? 0) - 1), 0),
		重复报告数: core.reduce((n, r) => n + Math.max(0, (r.reports ?? 0) - 1), 0),
		证据丢失数: core.reduce((n, r) => n + r.lost, 0),
		重复业务阶段执行次数: core.reduce((n, r) => n + r.repeated, 0),
		成功复用证据次数: recoveries.reduce((n, r) => n + (r.status === "passed" ? r.reused : 0), 0),
	};
	const updated = new Date().toISOString();
	const complete = trials.every((t) => t.status === "passed");
	// Keep each trial on its own line, including all raw trace events and pre-resume snapshots.
	const header = Object.entries({ environment, updated, complete, metrics, groups, rows }).map(
		([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`,
	);
	const records = trials.map((trial) => JSON.stringify(trial));
	writeFileSync(
		join(directory, "results.json"),
		`{\n${header.join(",\n")},\n"trials": [\n${records.join(",\n")}\n]\n}\n`,
	);
	const lines = [
		"# 单任务检查点恢复实验",
		"",
		`${started} 至 ${updated}，${environment.os}，Node ${baseline.node}，SQLite ${environment.sqlite}，Durable ${baseline.durable}。父进程执行 child.kill('SIGKILL')，每次等待真实退出。`,
		"",
		`Git HEAD \`${baseline.commit}\`，Durable 源码树 \`${baseline.tree}\`，加载 \`${baseline.entry}\`。HEAD 不含未提交的应用改动。`,
		"",
		"## 主实验",
		"",
		"仅 B–H 和 J 计作正向故障恢复。G 计划强杀三次，只算一例。A 正常执行，H2 删除冻结快照后应失败，I 并发提交八次。下表前七项仅统计正向恢复，成功复用仅计通过的正向恢复，其余计数覆盖整个主实验。",
		"",
		"| 指标 | 实测 |",
		"|---|---:|",
		...Object.entries(metrics).map(([name, value]) => `| ${name} | ${value} |`),
		"",
		"| 实验类型 | 计划 | 实际执行 | 验证通过 | 验证失败 | 未完成 |",
		"|---|---:|---:|---:|---:|---:|",
		...groups.map((g) => `| ${g.kind} | ${g.planned} | ${g.executed} | ${g.passed} | ${g.failed} | ${g.pending} |`),
		"",
		"| 案例 | 类型 | 验证 | 强杀 / 计划 | 重跑 | 复用 | 任务 | 报告 |",
		"|---|---|---|---:|---:|---:|---:|---:|",
		...core.map(
			(r) =>
				`| ${r.id} | ${r.kind} | ${r.status} | ${r.hits}/${r.plannedStops} | ${r.repeated} | ${r.reused} | ${r.tasks ?? "—"} | ${r.reports ?? "—"} |`,
		),
		"",
		"按原请求核对任务数和报告数，H 另用新请求验证已修改的输入。重复按跨进程阶段开始记录的超出次数计算。复用按恢复时读到、跳过对应阶段且与最终内容一致的证据计，每个任务内同一阶段只计一次。命中要求观测到指定阶段和事件，创建边界要求已查到任务且尚无阶段事件。未命中只计已尝试的故障点，未执行部分保留在计划中。缺少观测不能证明无重复或遗漏。",
		"",
		"## 取证后中断的成对实验",
		"",
		"A 组从空库重新提交固定输入，B 组重开原库。双方都在变更提取提交后强杀。比较冻结输入、完整证据和影响结论。前四列操作次数按两次进程中的阶段开始记录累加，不含单独的快照校验读。",
		"",
		"| 组别与轮次 | 验证 | 依赖 | 发布 | 提取 | 用法 | 重跑 | 复用 | 报告 | 再启动到完成 ms |",
		"|---|---|---:|---:|---:|---:|---:|---:|---:|---:|",
		...rows
			.slice(core.length)
			.map(
				(r) =>
					`| ${r.id} | ${r.status} | ${r.dependencies} | ${r.releases} | ${r.extractions} | ${r.usages} | ${r.repeated} | ${r.reused} | ${r.reports ?? "—"} | ${r.lastProcessMs?.toFixed(2) ?? "—"} |`,
			),
		"",
		"父进程使用 performance.now()，从拉起第二个进程到收到关闭后完成消息，包含 Node 启动、取锁、开库和关库。仅测本机固定输入，未接入网络或模型，耗时不能外推线上性能或费用。",
		"",
		...trials.flatMap((t) => (t.error ? [`### ${t.id}`, "", "~~~", t.error, "~~~", ""] : [])),
		complete ? "本批全部符合预期。" : "存在失败或未完成项，不能据此验收。",
		"阶段日志用于观测，重开后读取的 Durable 任务和文档用于判定。参见[原始轨迹与检查点](results.json)。",
		"",
	];
	writeFileSync(join(directory, "report.md"), lines.join("\n"));
}
