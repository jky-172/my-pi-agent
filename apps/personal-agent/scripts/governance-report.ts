// Reproduce each offline probe before publishing numbers. A failing assertion stops report generation.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import agent from "@earendil-works/pi-agent-core/package.json" with { type: "json" };
import { fauxAssistantMessage as answer } from "@earendil-works/pi-ai";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { taskContext } from "../src/analysis/execution.ts";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { openAnalysisTelemetry } from "../src/runtime/telemetry.ts";
import { checkAccess, toolNames } from "../src/tools/protocol.ts";
import { baseline } from "./check-durable-baseline.ts";
import { budgetCompetition } from "./governance-budget.ts";
import { runPermissions } from "./governance-permissions.ts";
import { runGovernanceRecovery } from "./governance-recovery.ts";
import { runTraceCase, scenarios } from "./governance-traces.ts";

const defaults = settings("faux", "prepared", {});
function quantiles(samples: number[]) {
	const sorted = samples.toSorted((a, b) => a - b);
	const nearest = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(6));
	return { n: sorted.length, p50: nearest(0.5), p95: nearest(0.95) };
}
async function measurements() {
	const path = await mkdtemp(join(tmpdir(), "governance-bench-"));
	try {
		const inputs = { ...freezeInput(path, demoRequest("bench")), agent: defaults };
		const ctx = taskContext(path, inputs, {});
		const auth: number[] = [],
			record: number[] = [],
			query: number[] = [];
		const store = await openAnalysisTelemetry(path);
		assert(store);
		try {
			await withAgent(
				join(path, "run"),
				async (host) => {
					const input = { ...freezeInput(host.directory, demoRequest("bench")), agent: defaults };
					const { taskId } = await host.submitAnalysis(input);
					host.harness.resume();
					await host.harness.waitForTask(taskId, context);
					const trace = await host.traceTask("demo", taskId);
					assert.equal(trace?.status, "completed");
					for (let i = 0; i < 30; i++) {
						const start = performance.now();
						for (let n = 0; n < 100; n++)
							assert.equal(checkAccess(ctx, inputs.packageName, "read_dependency"), undefined);
						auth.push((performance.now() - start) / 100);
						const event = {
							kind: "committed",
							phase: "read_dependency",
							traceId: randomUUID(),
							executionId: randomUUID(),
							ownerId: "demo",
							analysisId: "bench",
							taskId,
							at: new Date().toISOString(),
							elapsedMs: 0,
							restarts: 0,
							evidenceRefs: [],
						} as const;
						const begin = performance.now();
						store.record({ ...event, evidenceRefs: [] });
						record.push(performance.now() - begin);
						const read = performance.now();
						const result = await host.traceTask("demo", taskId);
						query.push(performance.now() - read);
						assert.equal(result?.traceId, trace.traceId);
					}
				},
				{
					tools: {
						resolveModel: () => scriptedModel([answer('{"reviewed":["r1"],"changes":[],"locations":[]}')]),
					},
				},
			);
		} finally {
			await store.close();
		}
		return { authorization: quantiles(auth), record: quantiles(record), query: quantiles(query) };
	} finally {
		await rm(path, { recursive: true, force: true, maxRetries: 3 });
	}
}

function total<T>(rows: T[], field: (row: T) => number) {
	return rows.reduce((n, row) => n + field(row), 0);
}

async function measure() {
	const permissions = await runPermissions();
	const traces = [];
	for (const scenario of scenarios) traces.push(await runTraceCase(scenario));
	const recovery = await runGovernanceRecovery();
	// Reconcile each reopen independently. D exits before reservation. E stops after the durable
	// reservation but before delivery, so provider receipts alone undercount its spent budget.
	const balances = recovery.flatMap((r) => {
		let spent = 0;
		return r.remainingAtRestart.map((remaining, i) => {
			const last = r.runs[i];
			spent += last.providerRequests + Number(last.point === "reserved");
			return { case: r.case, open: i + 2, expected: r.limit - spent, remaining };
		});
	});
	for (const row of balances) assert.equal(row.remaining, row.expected, `restart balance ${row.case}/${row.open}`);
	const races = [];
	for (let i = 0; i < 10; i++) races.push(await budgetCompetition());
	const benchmark = {
		...(await measurements()),
		reserve: quantiles(races.flatMap((r) => r.reserveMs)),
		settle: quantiles(races.flatMap((r) => r.settleMs)),
	};
	const deniedRecovery = recovery.find((r) => r.case === "D");
	assert(deniedRecovery);
	const recovered = recovery.filter((r) => r.trace);
	const expected = total(traces, (r) => r.phaseStarts) + total(recovered, (r) => r.trace?.phaseStarts ?? 0);
	const missing =
		total(traces, (r) => r.missingPhaseSpans.length) +
		total(recovered, (r) => r.trace?.missingPhaseSpans.length ?? 0);
	const ceiling = traces.find((r) => r.scenario === "exhausted");
	const batch = traces.find((r) => r.scenario === "batch");
	assert(ceiling && batch);
	const toolRows = traces.flatMap((t) => t.trace.tools);
	return {
		environment: {
			commit: baseline.commit,
			uncommitted: !!execFileSync("git", ["status", "--porcelain", "--", "apps/personal-agent"], {
				cwd: join(import.meta.dirname, "../../.."),
				encoding: "utf8",
			}).trim(),
			node: baseline.node,
			os: [platform(), release(), arch()].join(" "),
			durable: baseline.durable,
			agentCore: agent.version,
			defaults,
			toolNames,
			generatedAt: new Date().toISOString(),
			runsPerCase: 1,
		},
		summary: {
			permissions: {
				cases: permissions.length + 1,
				requests: total(permissions, (r) => r.unauthorizedRequests),
				denied: total(permissions, (r) => r.denied),
				deniedQueries: total(permissions, (r) => r.deniedTraceLookups),
				unauthorizedReads: total(permissions, (r) => r.unauthorizedReads) + deniedRecovery.unauthorizedReads,
				unauthorizedHttp: total(permissions, (r) => r.unauthorizedHttp) + deniedRecovery.unauthorizedHttp,
				crossOwnerReuse: total(permissions, (r) => r.crossOwnerReuse),
				revoked: deniedRecovery.reason,
				leakChecks: total(permissions, (r) => r.leakChecks),
				leaks: total(permissions, (r) => r.leaks),
			},
			budget: {
				max: defaults.maxModelAttempts,
				providerRequestsAtCeiling: ceiling.providerRequests,
				blockedNextRequest: Number(ceiling.trace.reason === "model_budget_exhausted"),
				races: races.length,
				contenders: total(races, (r) => r.competitors),
				winners: total(races, (r) => r.winners),
				replays: total(races, (r) => r.replayed),
				overages:
					races.filter((r) => r.remaining < 0).length +
					traces.filter((r) => r.providerRequests > r.trace.config.maxModelAttempts).length +
					recovery.filter((r) => r.attempts.length > r.limit || r.providerRequests > r.limit).length,
				kills: total(recovery, (r) => r.runs.filter((x) => x.signal === "SIGKILL").length),
				attempts: total(recovery, (r) => r.attempts.length),
				arrivals: total(recovery, (r) => r.providerRequests),
				unknown: total(recovery, (r) => r.unknown),
				resets: balances.filter((b) => b.remaining > b.expected).length,
				exceededBatch: {
					requested: batch.trace.budget.modelToolRequests,
					executed: batch.trace.budget.executed,
					rejected: batch.trace.budget.rejected,
					paired: batch.trace.tools.filter((c) => c.paired).length,
				},
			},
			tools: {
				modelRequested: toolRows.filter((t) => t.origin === "model").length,
				prepared: toolRows.filter((t) => t.origin === "host").length,
				authorized: total(traces, (r) => r.trace.budget.authorized),
				executed: total(traces, (r) => r.trace.budget.executed),
				reused: total(traces, (r) => r.trace.budget.reused),
				repeated: total(traces, (r) => r.trace.budget.repeated),
				rejected: total(traces, (r) => r.trace.budget.rejected),
				timeouts: total(traces, (r) => r.trace.budget.timeouts),
				failures: total(traces, (r) => r.trace.budget.failed),
				cancelled: total(traces, (r) => (r.scenario === "tool_cancel" ? r.aborted : 0)),
				httpRequests: total(traces, (r) => r.httpRequests),
			},
			observation: {
				traceTasks: traces.length + recovered.length,
				modelAttempts: total(traces, (r) => r.trace.attempts.length) + total(recovered, (r) => r.attempts.length),
				toolCalls: toolRows.length + total(recovered, (r) => r.modelTools.length + r.preparation.length),
				recovered: recovered.length,
				expectedPhaseSpans: expected,
				missingPhaseSpans: missing,
				redactionChecks: total(traces, (r) => r.leakChecks),
				leaks: total(traces, (r) => r.leaks),
			},
			benchmark,
		},
		permissions,
		traces,
		recovery,
		balances,
		races,
	};
}

function markdown(data: Awaited<ReturnType<typeof measure>>) {
	const {
		environment: e,
		summary: { permissions: p, budget: b, tools: t, observation: o, benchmark },
		traces,
		recovery,
	} = data;
	const c = e.defaults;
	const batch = b.exceededBatch;
	return [
		"# 3.3 单机执行治理实验",
		"",
		`生成于 ${e.generatedAt}。Git HEAD ${e.commit}，${e.uncommitted ? "含未提交的应用改动" : "应用工作区干净"}。Node ${e.node}，${e.os}，Pi Agent Core ${e.agentCore}，Pi Durable ${e.durable}。`,
		"",
		`每个业务场景运行 ${e.runsPerCase} 次。实际运行 Pi Agent、Durable、SQLite 和子进程。模型为 ${c.provider}/${c.modelId}，HTTP 使用本地替身。无真实账单，未知用量为 null。默认模型 / 工具上限 ${c.maxModelAttempts} / ${c.maxToolCalls}，每次最多 ${c.maxOutputTokens} 输出 Token，模型 / 工具 / 任务超时为 ${c.requestTimeoutMs} / ${c.toolTimeoutMs} / ${c.taskTimeoutMs} ms。白名单为 ${e.toolNames.join("、")}，再按用户、项目、快照、仓库和任务收窄。每例实参见 [JSON](results.json)。`,
		"",
		"## 权限与预算",
		"",
		`- 权限 A–E 共 ${p.cases} 类。拒绝 ${p.denied}/${p.requests} 个越权请求，含 ${p.deniedQueries} 个跨用户查询。D 单列，撤权恢复以 ${p.revoked} 停止。未授权文件读取 ${p.unauthorizedReads}，HTTP ${p.unauthorizedHttp}，跨用户误用 ${p.crossOwnerReuse}。敏感内容检查 ${p.leakChecks} 次，泄漏 ${p.leaks} 次。`,
		`- 模型上限 ${b.max}，循环场景独立观测到 ${b.providerRequestsAtCeiling} 次 Faux 请求，下一次请求被阻止 ${b.blockedNextRequest} 次。受控 Durable 竞争 ${b.races} 轮、${b.contenders} 个提交、${b.winners} 个成功。重复结算 ${b.replays} 次，每轮还拒绝了冲突用量和错误 ID。竞争、轨迹及强杀场景超额 ${b.overages} 次。`,
		`- 单批请求 ${batch.requested} 个工具，执行 ${batch.executed}，拒绝 ${batch.rejected}，配对结果 ${batch.paired}。Pi 逐个执行，未测试并行 Agent。`,
		`- 强杀 ${b.kills} 次，扣额 ${b.attempts} 次，Faux 实收 ${b.arrivals} 次。结算未知 ${b.unknown} 次，全部 ${b.attempts} 次都没有可信 Token。重启预算重置 ${b.resets} 次。`,
		"",
		"| 断点 | 各进程实收 | 接管时剩余 | 尝试结果 | 终态 |",
		"|---|---|---|---|---|",
		...recovery.map(
			(r) =>
				`| ${r.case} · ${r.point} | ${r.runs.map((x) => x.providerRequests).join(" → ")} | ${r.remainingAtRestart.join(" → ")} | ${r.statuses.join(" / ") || "无"} | ${r.reason ?? r.outcome} |`,
		),
		"",
		"## 轨迹与工具",
		"",
		`${traces.length} 个独立轨迹场景中模型发起 ${t.modelRequested} 次工具请求，另有宿主准备 ${t.prepared} 次。授权通过 ${t.authorized}，可确认执行 ${t.executed}，复用 ${t.reused}，重复 ${t.repeated}，拒绝 ${t.rejected}。执行失败 ${t.failures} 次，其中超时 ${t.timeouts} 次。另有 ${t.cancelled} 次 HTTP 工具被取消。独立 HTTP 探针实收 ${t.httpRequests} 次。被取消且未结算的调用不算已确认执行。`,
		"",
		"| 场景 | 终态 / 原因 | Faux 实收 | 工具执行 / 复用 / 拒绝 | 缺少阶段记录 |",
		"|---|---|---:|---|---:|",
		...traces.map(
			({ scenario, providerRequests, trace: x, missingPhaseSpans }) =>
				`| ${scenario} | ${x.status} / ${x.reason ?? "—"} | ${providerRequests} | ${x.budget.executed} / ${x.budget.reused} / ${x.budget.rejected} | ${missingPhaseSpans.length} |`,
		),
		"",
		`以上场景加 ${o.recovered} 个允许查询的恢复任务，可追溯 ${o.traceTasks} 个任务、${o.modelAttempts} 次模型预留和 ${o.toolCalls} 条工具记录。撤权 D 不计入。每条独立捕获的 phase_started 应匹配同一执行 ID 与阶段的结束 Span，共 ${o.expectedPhaseSpans} 条，缺 ${o.missingPhaseSpans} 条。强杀会丢失未结束或未刷盘的 Span，另有故意破坏观测存储的场景。此项随刷盘时机变化。轨迹组脱敏检查 ${o.redactionChecks} 次，失败 ${o.leaks} 次。`,
		"",
		"## 本机耗时",
		"",
		"| 操作 | 样本数 | P50 ms | P95 ms |",
		"|---|---:|---:|---:|",
		...Object.entries(benchmark).map(([name, q]) => `| ${name} | ${q.n} | ${q.p50} | ${q.p95} |`),
		"",
		"按最近秩取分位数。authorization 每个样本平均 100 次检查，record 测单阶段入队，query 包含本地刷新和业务关联。reserve 与 settle 为相同输入每轮前 3 次即时事务，含排队与 SQLite 写入。仅测局部操作，不推算线上延迟或整套治理的净开销。",
		"",
		"从应用目录执行 `npm run demo:governance`。参见[设计与验收说明](../../docs/governance.md)。",
		"",
	].join("\n");
}

const result = await measure();
const out = join(import.meta.dirname, "../experiments/governance");
await mkdir(out, { recursive: true });
await writeFile(join(out, "results.json"), `${JSON.stringify(result, null, 2)}\n`);
await writeFile(join(out, "report.md"), markdown(result));
console.log(JSON.stringify(result.summary, null, 2));
