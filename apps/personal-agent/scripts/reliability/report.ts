// Derive counts from a single archived plan and its original observations. Never discard a failed row.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { recoveryTimes } from "./process.ts";
import type { plan, Run } from "./protocol.ts";

type Timing = ReturnType<typeof recoveryTimes>;
type Costs = {
	read_dependency: number;
	fetch_release_range: number;
	find_symbol_usage: number;
	requests: number;
	repeated: number;
	timing: Timing;
};
type Row = Run & {
	details?: {
		timing?: Timing;
		pair?: { A: Costs; B: Costs; sameResult: boolean };
		revocation?: { after: { files: number; model: number; pages: number; exposed: number } };
		budget?: {
			reservations: number;
			receipts: number[];
			received: number;
			afterRestart: number;
			settled: number;
			unknown: number;
			released: number;
			remaining: number;
		};
	};
};
type Archive = {
	batch: string;
	experimentId: string;
	environment: { sourceHash: string; node: string; os: string; release: string; arch: string; durable: string };
	plan: typeof plan;
	planned: number;
	runs: Row[];
};

function main() {
	const {
		values: { dir, save },
	} = parseArgs({
		options: { dir: { type: "string", default: "experiments/reliability/regression" }, save: { type: "boolean" } },
	});
	const data: Archive = JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
	const manifest: { experimentId: string; planned: number; runs: string[]; plan: typeof plan } = JSON.parse(
		readFileSync(join(dir, "manifest.json"), "utf8"),
	);
	assert.equal(manifest.experimentId, data.experimentId);
	assert.deepEqual(manifest.plan, data.plan);
	assert.deepEqual(
		manifest.runs,
		data.runs.map((r) => r.runId),
	);
	assert.equal(manifest.planned, data.planned);
	assert.equal(new Set(manifest.runs).size, data.planned);
	const report = measure(data);
	console.log(report);
	if (save) writeFileSync(join(dir, "measurements.md"), `${report}\n`, { flag: "wx" });
	if (!data.runs.every(passed)) process.exitCode = 1;
}

function killed(r: Row) {
	return r.attempts.filter((a) => a.hit && a.signal === "SIGKILL" && a.code === null && !a.timeout).length;
}
function passed(r: Row) {
	return (
		r.status === "passed" &&
		r.manual === 0 &&
		killed(r) === target(r) &&
		r.attempts.length > 0 &&
		r.attempts.every((a) => a.pid && !a.timeout)
	);
}
function target(r: Row) {
	if (
		r.category === "normal" ||
		(r.scenario === "F10" && r.faultPoint !== "before_restart") ||
		(r.scenario === "F12" && r.category === "control")
	)
		return 0;
	return r.scenario === "F09" ? 4 : 1;
}

function measure({ runs, environment: e, batch, experimentId, plan }: Archive) {
	const out: string[] = [
		`# ${batch} · ${experimentId}`,
		"",
		`${e.os} ${e.release} ${e.arch} · Node ${e.node} · Pi Durable ${e.durable}`,
		"",
		`源码摘要 \`${e.sourceHash}\``,
		"",
	];
	const core = runs.filter((r) => Object.hasOwn(plan.core, r.scenario) && r.fixtureId === "B");
	const recovery = runs.filter((r) => r.category === "recovery");
	const done = recovery.filter(passed);
	const subset = (id: string) => runs.filter((r) => r.scenario === id && passed(r));
	out.push(
		"| 范围 | 计划 | 已启动 | 计划强杀 | 命中并强杀 | 通过 | 人工补偿 |",
		"|---|---:|---:|---:|---:|---:|---:|",
	);
	function line(name: string, rows: Row[]) {
		if (rows.length)
			out.push(
				`| ${name} | ${rows.length} | ${rows.filter((r) => r.attempts.some((a) => a.pid)).length} | ${sum(rows.map(target))} | ${sum(rows.map(killed))} | ${rows.filter(passed).length} | ${sum(rows.map((r) => r.manual))} |`,
			);
	}
	line("合计", runs);
	line("核心 B 子集", core);
	line("正常", subsetOf("normal"));
	line("自动恢复", recovery);
	line("安全停止或拒绝", subsetOf("stop"));
	line("对照", subsetOf("control"));
	function subsetOf(category: Row["category"]) {
		return runs.filter((r) => r.category === category);
	}
	out.push(
		"",
		["failed", "not_triggered", "timeout", "blocked", "not_run"]
			.map((s) => `${s} ${runs.filter((r) => r.status === s).length}`)
			.join(" · "),
	);
	for (const r of runs.filter((r) => !passed(r)))
		out.push(
			"",
			`- ${r.scenario} ${r.faultPoint} ${r.runId} ${r.status} · ${r.difference?.split("\n")[0] ?? "无记录"}`,
		);
	if (core.length) {
		out.push(
			"",
			"## 核心五处",
			"",
			"| 位置 | 计划 | 命中 | 最长连续通过 | T5−T1 原始毫秒，按计划顺序 |",
			"|---|---:|---:|---:|---|",
		);
		for (const id of Object.keys(plan.core)) {
			const rows = core.filter((r) => r.scenario === id);
			if (!rows.length) continue;
			let streak = 0,
				best = 0;
			for (const r of rows) {
				streak = passed(r) ? streak + 1 : 0;
				best = Math.max(streak, best);
			}
			out.push(
				`| ${id} | ${rows.length} | ${sum(rows.map(killed))} | ${best} | ${rows.map((r) => r.details?.timing?.total.toFixed(1) ?? "—").join(" / ")} |`,
			);
		}
	}
	if (done.length) {
		out.push(
			"",
			"## 自动恢复耗时",
			"",
			"仅列通过案例，未完成者仍计入上表分母。单位为毫秒。P95 取向上取整的秩，少于 20 条不列。",
			"",
			"| 指标 | n | 最小 | 中位 | 最大 | P95 |",
			"|---|---:|---:|---:|---:|---:|",
		);
		for (const k of ["takeover", "storage", "scheduling", "total", "downtime"] as const) {
			const v = done
				.map((r) => {
					const time = r.details?.timing;
					assert(time);
					return time[k];
				})
				.sort((a, b) => a - b);
			const n = v.length;
			out.push(
				`| ${k} | ${n} | ${v[0].toFixed(1)} | ${((v[Math.floor((n - 1) / 2)] + v[Math.floor(n / 2)]) / 2).toFixed(1)} | ${v[n - 1].toFixed(1)} | ${n >= 20 ? v[Math.ceil(n * 0.95) - 1].toFixed(1) : "—"} |`,
			);
		}
	}
	const pairs = subset("F07").map((r) => {
		const p = r.details?.pair;
		assert(p);
		return { point: r.faultPoint, ...p };
	});
	if (pairs.length) {
		out.push(
			"",
			"## 检查点成对实验",
			"",
			"依次列重启后依赖读取、发布区间读取、符号查询、模型收件、重复读取、T5−T1 毫秒。",
			"",
			"| 断点 | A 重做已提交读取 | B 原库续跑 | 结果一致 |",
			"|---|---|---|---|",
		);
		function costs(c: Costs) {
			return [
				c.read_dependency,
				c.fetch_release_range,
				c.find_symbol_usage,
				c.requests,
				c.repeated,
				c.timing.total.toFixed(1),
			].join(" / ");
		}
		for (const p of pairs) out.push(`| ${p.point} | ${costs(p.A)} | ${costs(p.B)} | ${p.sameResult ? "是" : "否"} |`);
		const a = sum(pairs.map((p) => p.A.repeated)),
			b = sum(pairs.map((p) => p.B.repeated));
		out.push(
			"",
			`重复读取从 ${a} 次变为 ${b} 次。${a ? `减少 ${(((a - b) * 100) / a).toFixed(1)}%。` : "基线为零，不计算比例。"}`,
			"",
			"```mermaid",
			"xychart-beta",
			'    title "重启后重复业务读取次数"',
			'    x-axis ["A 重读", "B 续跑"]',
			`    y-axis "次数" 0 --> ${Math.max(1, a, b)}`,
			`    bar [${a}, ${b}]`,
			"```",
		);
	}
	const budget = [...subset("F08"), ...subset("F09")];
	if (budget.length) {
		out.push(
			"",
			"## 预算",
			"",
			"| 位置 | 预留 | 分进程收件 | 收件 | 重启后新增 | 结算 | 未知 | 释放 | 剩余 |",
			"|---|---:|---|---:|---:|---:|---:|---:|---:|",
		);
		for (const r of budget) {
			const b = r.details?.budget;
			assert(b);
			out.push(
				`| ${r.faultPoint} | ${b.reservations} | ${b.receipts.join(" + ")} | ${b.received} | ${b.afterRestart} | ${b.settled} | ${b.unknown} | ${b.released} | ${b.remaining} |`,
			);
		}
	}
	const boundaries = subset("F10");
	if (boundaries.length) {
		const counts = boundaries.map((r) => {
			const after = r.details?.revocation?.after;
			assert(after);
			return after;
		});
		out.push(
			"",
			`撤权通过 ${counts.length} 例。新增读取、取页、模型收件、暴露条数依次为 ${(["files", "pages", "model", "exposed"] as const).map((k) => sum(counts.map((c) => c[k]))).join(" / ")}。`,
		);
	}
	if (!runs.every(passed)) {
		out.push("", "存在未通过的用例，业务异常总数尚未核清，不能按零处理。");
	} else {
		out.push(
			"",
			"## 业务结果",
			"",
			"仅计原库主线。F07 的副本、F14 的隔离对照库单列于原始记录。",
			"",
			"| 用例 | 任务 | 报告 | 确认 | 待核实 | 跳过 | 业务工具 | 模型收件 | 调度取页 |",
			"|---|---:|---:|---:|---:|---:|---:|---:|---:|",
		);
		const metrics = runs.map((r) => business(r, plan));
		for (const id of new Set(runs.map((r) => r.scenario))) {
			const group = metrics.filter((_, i) => runs[i].scenario === id);
			out.push(
				`| ${id} | ${(["tasks", "reports", "notify", "review", "skip", "tools", "requests", "pages"] as const).map((k) => sum(group.map((m) => m[k]))).join(" | ")} |`,
			);
		}
		out.push("");
		for (const [k, name] of [
			["tasksExtra", "重复任务"],
			["reportsExtra", "重复报告"],
			["reportsMissing", "报告遗漏"],
			["noticesExtra", "重复确认提醒"],
			["omitted", "提醒遗漏"],
			["spurious", "提醒误发"],
			["partial", "部分提交"],
			["over", "预算超限"],
		] as const)
			out.push(`- ${name} ${sum(metrics.map((m) => m[k]))}`);
		const base = metrics[runs.findIndex((r) => r.category === "normal")];
		if (base && done.length) {
			const completed = metrics.filter((_, i) => runs[i].category === "recovery");
			out.push(
				"",
				`无故障样例每任务 ${base.tools} 次业务读取和 ${base.requests} 次模型收件。自动恢复组按各任务路径计算，纯规则任务的模型基线为 0，订阅确认没有分析。额外读取 ${sum(completed.map((m) => Math.max(0, m.tools - m.tasks * base.tools)))} 次，额外模型请求 ${sum(completed.map((m) => Math.max(0, m.requests - m.models * base.requests)))} 次。安全停止与对照组不并入差值。`,
			);
		}
	}
	return out.join("\n");
}

function sum(v: number[]) {
	return v.reduce((a, b) => a + b, 0);
}

// Count only canonical tasks. Never count a repeat scan or a hash check as an analysis tool.
function business(r: Row, plan: Archive["plan"]) {
	const attempts = r.attempts.filter(
		(a) => ["start", "interrupt", "recover"].includes(a.role) || a.pid === r.details?.winner,
	);
	const last = attempts.at(-1)?.sample?.after;
	assert(last);
	const { scenario: id, faultPoint: point } = r;
	const none = ["before_scan", "after_fetch", "confirmation"].includes(point);
	const complete = r.category !== "stop" || point === "before_detail";
	const f = plan.fixtures[r.fixtureId];
	const expected = none ? 0 : id === "F11" ? 2 : id === "F12" ? 4 : 1;
	const intended =
		id === "F14" || !complete || f.decision !== "notify"
			? []
			: id === "F11"
				? [200, 210]
				: id === "F12"
					? [150, 200, 220]
					: [f.id];
	const notices = last.inbox.filter((n) => n.kind === "notify");
	const seen = new Set(notices.map((n) => n.releaseId));
	const tasks = last.tasks.length;
	const reports = last.tasks.filter((t) => t.report).length;
	const requests = sum(attempts.map((a) => a.sample?.requests ?? 0));
	const tools =
		sum(attempts.map((a) => a.sample?.tools.length ?? 0)) +
		sum(last.tasks.map((t) => t.calls?.filter((c) => c.source === "executed").length ?? 0));
	const partial = attempts.some((a) =>
		[a.sample?.before, a.sample?.after].some(
			(s) =>
				s &&
				(s.events.some(
					(e) => !s.tasks.some((t) => t.taskId === e.taskId && t.trigger?.releaseId === e.releaseId),
				) ||
					(s.schedule?.cursor && !s.events.some((e) => e.releaseId === s.schedule?.cursor?.releaseId)) ||
					s.tasks.some((t) => {
						const success = t.status === "completed";
						return (
							success !== Boolean(t.report) ||
							success !== Boolean(t.terminalReport) ||
							(Boolean(t.trigger) &&
								(!s.events.some((e) => e.taskId === t.taskId) ||
									success !== Boolean(t.decision) ||
									s.inbox.filter((n) => n.taskId === t.taskId).length !== Number(success)))
						);
					})),
		),
	);
	return {
		tasks,
		reports,
		notify: notices.length,
		review: last.inbox.filter((n) => n.kind === "review").length,
		skip: last.inbox.filter((n) => n.kind === "skip").length,
		tools,
		requests,
		pages: sum(attempts.map((a) => a.sample?.pages ?? 0)),
		models: last.tasks.filter((t) => t.input.agent).length,
		tasksExtra: Math.max(0, tasks - expected),
		reportsExtra: Math.max(0, reports - (complete ? expected : 0)),
		reportsMissing: complete ? Math.max(0, expected - reports) : 0,
		noticesExtra: notices.length - seen.size,
		omitted: intended.filter((key) => !seen.has(key)).length,
		spurious: notices.filter((n) => !intended.includes(n.releaseId)).length,
		partial: Number(partial),
		over: Number(
			last.tasks.some((t) => t.attempts.length > 4) || requests > 4 * last.tasks.filter((t) => t.input.agent).length,
		),
	};
}
if (import.meta.main) main();
