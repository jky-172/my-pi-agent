// Project the same sealed answer before and after the consistency check. Never rewrite its structured decision.
import assert from "node:assert/strict";
import type { Prediction } from "../week3/score.ts";
import type { Variant } from "./transport.ts";

const models = ["flash", "glm"] as const;
const stages = ["static", "public"] as const;

export type Observation = {
	caseId: string;
	model: Variant;
	stage: (typeof stages)[number];
	inputDigest: string;
	status: Prediction["status"];
	decision: Prediction["decision"];
	accepted: boolean;
	verdict: "consistent" | "conflict" | "review" | null;
	reason: string | null;
};
type Cell = ReturnType<typeof cell>;
type Difference = ReturnType<typeof difference>;
type Quartet = Record<Variant, Record<Observation["stage"], Cell>> & { caseId: string };

/** Join on the planned cases first. Text withheld by the host is not an extra request or a corrected answer. */
export function effects(ids: readonly string[], observations: readonly Observation[]) {
	const plan = new Set(ids);
	assert.equal(ids.length, plan.size, "duplicate_case");
	for (const o of observations) {
		assert(plan.has(o.caseId), "unplanned_observation");
		assert(o.inputDigest, "missing_input");
		assert(!o.accepted || o.status === "completed", "unfinished_acceptance");
		assert(!o.accepted || o.verdict !== null, "missing_verdict");
	}
	const cases = ids.map((caseId) => {
		const read = (model: Variant, stage: Observation["stage"]) => {
			const matches = observations.filter((o) => o.caseId === caseId && o.model === model && o.stage === stage);
			assert(matches.length <= 1, "duplicate_observation");
			return cell(caseId, model, stage, matches[0]);
		};
		const item = {
			caseId,
			flash: { static: read("flash", "static"), public: read("flash", "public") },
			glm: { static: read("glm", "static"), public: read("glm", "public") },
		};
		for (const stage of stages) {
			const base = item.flash[stage],
				next = item.glm[stage];
			if (base.inputDigest && next.inputDigest)
				assert.equal(base.inputDigest, next.inputDigest, "unmatched_model_inputs");
		}
		return item;
	});
	const rows = cases.flatMap((c) => models.flatMap((m) => stages.map((s) => c[m][s])));
	const groups = models.flatMap((model) =>
		stages.map((stage) => ({ model, stage, ...summarize(cases.map((c) => c[model][stage])) })),
	);
	const pairs = [
		...stages.map((stage) =>
			pair(
				"glm/flash",
				stage,
				cases.map((c) => difference(c.flash[stage], c.glm[stage])),
			),
		),
		...models.map((model) =>
			pair(
				"public/static",
				model,
				cases.map((c) => difference(c[model].static, c[model].public)),
			),
		),
	];
	return {
		groups,
		rows,
		pairs,
		interaction: interaction(cases),
		notes: [
			"每题每模型每阶段至多一次回答。校验前只看结构验收及文本是否可用，校验后还需一致。拦截只隐藏解释，保留结构化结论。",
			"planned 保留未跑、失败和缺失。common 要求双方尝试，completed 要求双方完成，accepted 要求双方结构验收通过。",
			"同一阶段模型对照使用同一输入。不同阶段只比较解释展示情况，静态风险与公开检查结论按各自口径解读。",
			"模型差值为 GLM 减 Flash，阶段差值为公开日志减静态。配对交互为校验后的差值减校验前的差值，四组交互按同题计算。",
			"展示率分母为计划题数，拦截率分母为校验前可展示的题数。原始回答重采样可能改变结果。盲审尚未签认，展示率、规则拦截数均不能解释为真实正确率。",
		],
	};
}

function cell(caseId: string, model: Variant, stage: Observation["stage"], o?: Observation) {
	const status = o?.status ?? "missing";
	const attempted = status === "completed" || status === "failed" || status === "timeout";
	const before = o?.accepted ?? false;
	const after = before && o?.verdict === "consistent";
	return {
		caseId,
		model,
		stage,
		inputDigest: o?.inputDigest ?? null,
		status,
		attempted,
		decision: o?.decision ?? null,
		reason: o?.reason ?? null,
		verdict: o?.verdict ?? null,
		before,
		after,
		blocked: before && !after ? (o?.verdict ?? null) : null,
	};
}

function rate(count: number, total: number) {
	return total ? count / total : null;
}

function summarize(rows: Cell[]) {
	const count = (status: Cell["status"]) => rows.filter((r) => r.status === status).length;
	const before = rows.filter((r) => r.before).length,
		after = rows.filter((r) => r.after).length;
	const conflicts = rows.filter((r) => r.blocked === "conflict").length;
	const review = rows.filter((r) => r.blocked === "review").length;
	const completed = count("completed");
	return {
		planned: rows.length,
		attempted: rows.filter((r) => r.attempted).length,
		completed,
		failed: count("failed"),
		timeout: count("timeout"),
		unsupported: count("unsupported"),
		notRun: count("not_run"),
		missing: count("missing"),
		rejected: completed - before,
		before,
		after,
		beforeRate: rate(before, rows.length),
		afterRate: rate(after, rows.length),
		blocked: before - after,
		conflicts,
		review,
		blockedRate: rate(before - after, before),
	};
}

function difference(base: Cell, next: Cell) {
	const before = Number(next.before) - Number(base.before);
	const after = Number(next.after) - Number(base.after);
	return {
		caseId: base.caseId,
		common: base.attempted && next.attempted,
		completed: base.status === "completed" && next.status === "completed",
		accepted: base.before && next.before,
		baseStatus: base.status,
		nextStatus: next.status,
		baseDecision: base.decision,
		nextDecision: next.decision,
		baseBlocked: base.blocked,
		nextBlocked: next.blocked,
		baseBefore: base.before,
		nextBefore: next.before,
		baseAfter: base.after,
		nextAfter: next.after,
		before,
		after,
		interaction: after - before,
	};
}

function pair(name: "glm/flash" | "public/static", fixed: Observation["stage"] | Variant, rows: Difference[]) {
	function totals(set: Difference[]) {
		const counts = (when: "before" | "after") => {
			const base = set.filter((r) => (when === "before" ? r.baseBefore : r.baseAfter)).length;
			const next = set.filter((r) => (when === "before" ? r.nextBefore : r.nextAfter)).length;
			const gains = set.filter((r) => r[when] > 0).length;
			const losses = set.filter((r) => r[when] < 0).length;
			return {
				base,
				next,
				gains,
				losses,
				both: next - gains,
				neither: set.length - base - gains,
				net: next - base,
				deltaRate: rate(next - base, set.length),
			};
		};
		const before = counts("before"),
			after = counts("after");
		return {
			cases: set.length,
			before,
			after,
			interaction: after.net - before.net,
			interactionRate: rate(after.net - before.net, set.length),
		};
	}
	return {
		pair: name,
		fixed,
		rows,
		planned: totals(rows),
		common: totals(rows.filter((r) => r.common)),
		completed: totals(rows.filter((r) => r.completed)),
		accepted: totals(rows.filter((r) => r.accepted)),
	};
}

// Keep the same cases in all four cells. Subtracting separately filtered stage averages can change the sample.
function interaction(cases: Quartet[]) {
	const rows = cases.map(({ caseId, flash, glm }) => {
		const all = [flash.static, flash.public, glm.static, glm.public];
		const prior = difference(flash.static, glm.static),
			next = difference(flash.public, glm.public);
		const before = next.before - prior.before,
			after = next.after - prior.after;
		return {
			caseId,
			common: all.every((r) => r.attempted),
			completed: all.every((r) => r.status === "completed"),
			accepted: all.every((r) => r.before),
			before,
			after,
			change: after - before,
		};
	});
	const totals = (set: typeof rows) => {
		const before = set.reduce((sum, r) => sum + r.before, 0),
			after = set.reduce((sum, r) => sum + r.after, 0);
		return {
			cases: set.length,
			before,
			after,
			change: after - before,
			beforeRate: rate(before, set.length),
			afterRate: rate(after, set.length),
			changeRate: rate(after - before, set.length),
		};
	};
	return {
		formula: "(glm.public - flash.public) - (glm.static - flash.static)",
		rows,
		planned: totals(rows),
		common: totals(rows.filter((r) => r.common)),
		completed: totals(rows.filter((r) => r.completed)),
		accepted: totals(rows.filter((r) => r.accepted)),
	};
}
