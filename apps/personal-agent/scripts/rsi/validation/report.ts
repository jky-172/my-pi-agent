// Only aggregate metrics leave custody. The label vault is opened after both receipts have been checked.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../../../src/evolution/validation.ts";
import { encode, put, read, seal, verify } from "../archive.ts";
import { judge } from "../judge.ts";
import { openLabels, openPlan } from "./private.ts";
import { reopen } from "./run.ts";

export function calculate(dir: string, pin: string, root: string) {
	const plan = openPlan(dir, pin);
	const { baseline, candidate, usage, evidence } = reopen(dir, pin, root, plan);
	const labels = openLabels(dir, plan);
	const score = judge("callTop3", plan.inputs, labels, baseline, candidate);
	assert(score.outcome !== "incomplete");
	const { base, next } = score.metrics;
	assert.equal(base.callTop3.denominator, plan.positives, "positive_drift");
	assert.equal(next.callTop3.denominator, plan.positives, "positive_drift");
	assert.equal(plan.inputs.length - plan.positives, plan.controls, "control_drift");
	assert(plan.controls > 0 && plan.positives > 0);
	const summary = {
		kind: plan.kind,
		formal: "not_run",
		optimizer: "M0",
		live: "P0",
		published: false,
		pin,
		root,
		positives: plan.positives,
		controls: plan.controls,
		usage,
		evidence,
		baseline: { top3: base.callTop3, strict: base.strict },
		candidate: { top3: next.callTop3, strict: next.strict },
		improved: score.improved,
		lostTop3: score.degraded,
		newErrors: score.rows.reduce((n, r) => n + r.addedErrors.length, 0),
		lostHits: score.rows.reduce((n, r) => n + r.lostHits.length, 0),
		newFalseWarnings: score.rows.filter((r) => r.falseRisk).length,
		lostWarnings: score.rows.filter((r) => r.lostRisk).length,
		decision: score.outcome,
		reasons: score.reasons,
	};
	const lines = [
		`# RSI ${plan.kind === "synthetic" ? "合成演练" : "开发预评估"}`,
		"",
		"正式验证未运行。保留 M0，真实策略 P0，发布关闭。仅评估 CommonJS 调用补查。",
		"",
		`完整调用正例 ${plan.positives} 题，反例 ${plan.controls} 题。`,
		"",
		"| 策略 | 调用 Top-3 | 严格命中 | 错误位置 | 漏掉位置 |",
		"| --- | --- | --- | --- | --- |",
		...[summary.baseline, summary.candidate].map(
			({ top3, strict }, i) =>
				`| ${i ? "P0 + CommonJS" : "P0"} | ${top3.numerator}/${top3.denominator} | ${strict.tp} | ${strict.fp} | ${strict.fn} |`,
		),
		"",
		`新增 Top-3 命中 ${summary.improved} 题，丢失 ${summary.lostTop3} 题。新增错误绑定 ${summary.newErrors} 个，丢失严格命中 ${summary.lostHits} 个。`,
		"两侧均未启用格式告警。此实验无法证明个人化、递归或格式告警收益。",
		"",
		`静态预测进程共 ${usage.workerInvocations} 次，含隔离启动约 ${Math.round(usage.wallMs)} 毫秒。模型请求、Token、客户代码执行和费用均为零。`,
		`开发判定 ${summary.decision}。本报告不能作为独立签认或发布依据。`,
		"",
	];
	return { summary, markdown: lines.join("\n"), rows: score.rows };
}

export function report(dir: string, pin: string, root: string) {
	const { summary, markdown, rows } = calculate(dir, pin, root);
	const out = join(dir, "report");
	mkdirSync(out, { mode: 0o700 });
	put(out, "summary.json", summary);
	put(out, "manifest.json", { details: hash(encode(rows)), markdown: hash(markdown) });
	writeFileSync(join(out, "report.md"), markdown, { flag: "wx" });
	put(join(dir, "private"), "details.audit", rows);
	return seal(out);
}

export function replay(dir: string, pin: string, root: string, reportPin: string) {
	const out = join(dir, "report");
	verify(out, reportPin);
	const { summary, markdown, rows } = calculate(dir, pin, root);
	assert.deepEqual(read(out, "summary.json"), summary, "summary_drift");
	assert.deepEqual(
		read(out, "manifest.json"),
		{ details: hash(encode(rows)), markdown: hash(markdown) },
		"manifest_drift",
	);
	assert.equal(readFileSync(join(out, "report.md"), "utf8"), markdown, "markdown_drift");
	assert.deepEqual(read(join(dir, "private"), "details.audit"), rows, "details_drift");
	return summary;
}
