// Attribute paired development outcomes after sealing. Reuse the frozen scorer for every rank and hit.
import assert from "node:assert/strict";
import { type Label, type Prediction, type ScoreInput, type Site, score } from "../week3/score.ts";
import { ablation } from "../week3-live/ablation.ts";

type Study = ReturnType<typeof ablation>;
type Comparison = Study["pairs"][number];
type Observation = ReturnType<typeof observation>;
type Status = ReturnType<typeof score>["rows"][number]["status"];

/** Keep cross-run availability, repeated ranking and actual tool exposure in separate comparisons. */
export function effects(
	inputs: ScoreInput[],
	labels: Label[],
	previous: Prediction[],
	current: Prediction[],
	first: Prediction[],
	control: Prediction[],
	lookups: number[],
) {
	assert(previous.length === inputs.length * 6, "previous_plan");
	assert(control.length === inputs.length && control.every((p) => p.group === "C"), "control_plan");
	const coverage = availability(score(inputs, previous, labels), score(inputs, current, labels));
	// Control and lookup are parallel branches. Their charges cannot be subtracted as cumulative stages.
	const unpriced = (p: Prediction): Prediction => ({ ...p, ms: null, microCny: null });
	const rows = current.map(unpriced),
		start = first.map(unpriced),
		repeat = control.map(unpriced);
	const main = ablation(inputs, labels, rows, start, lookups);
	const reroll = ablation(
		inputs,
		labels,
		[...rows.filter((p) => p.group !== "C"), ...repeat],
		start,
		inputs.map(() => 0),
	);
	const queried = ablation(inputs, labels, rows, repeat, lookups);
	const tools = toolExposure(main, queried);
	const used = new Set(tools.rows.filter((r) => r.lookups > 0).map((r) => r.caseId));
	const pairs = [
		compare(main, "C/B"),
		compare(main, "C-first/B"),
		compare(reroll, "C/C-first", "control/C-first"),
		compare(queried, "C/C-first", "C/control", used),
		compare(main, "E/C"),
		compare(main, "E/D"),
		compare(main, "B/A"),
		compare(main, "R/B"),
	];
	return {
		coverage,
		pairs,
		tools,
		notes: [
			"旧新批次只比较实际输出及失败原因。恢复表示上次缺少完整输出、本次完成。模型重采样和工程修改同时发生，不能分配独立因果贡献。",
			"planned 包含计划失败，common 要求两侧均尝试，含失败及超时。paired 仅比较两侧都完成的排序。胜负只计完整标注正例，部分标注单列已知行。",
			"control/C-first 比较无查询重排与初排。C/control 仅纳入实查题，未查时复用 control 不算平局。查询返回原索引位置，排序变化与发现新绑定分开。",
			"未查时如选择器无效或查询被拒，C 保留失败，独立 control 不代填。first、control、final 是原静态池中的不同源码行排名。",
			"单次实查的差异也可能来自重采样。费用及时间按独立请求回执核算，本表不对两个分支的累计值相减。",
		],
	};
}

function transition(before: Status, after: Status) {
	if (before === "completed") return after === "completed" ? "retained" : "lost";
	return after === "completed" ? "recovered" : "unavailable";
}

function availability(previous: ReturnType<typeof score>, current: ReturnType<typeof score>) {
	const rows = current.rows.map((p, i) => {
		const old = previous.rows[i];
		const kind = p.group === "A" ? "import" : p.group === "D" || p.group === "E" ? "diagnostic" : "call";
		const a = old.locations.find((l) => l.kind === kind);
		const b = p.locations.find((l) => l.kind === kind);
		assert(a && b);
		const changed = (from: Site[], to: Site[]) =>
			to.filter((s) => !from.some((t) => t.file === s.file && t.line === s.line));
		return {
			caseId: p.caseId,
			group: p.group,
			transition: transition(old.status, p.status),
			kind,
			complete: b.complete,
			previous: { status: old.status, reason: old.reason, decision: old.decision, top3: a.top3 },
			current: { status: p.status, reason: p.reason, decision: p.decision, top3: b.top3 },
			gainedLines: changed(a.knownTop, b.knownTop),
			lostLines: changed(b.knownTop, a.knownTop),
		};
	});
	const groups = current.groups.map(({ group, planned, completed }) => {
		const groupRows = rows.filter((r) => r.group === group);
		const count = (state: (typeof rows)[number]["transition"]) =>
			groupRows.filter((r) => r.transition === state).length;
		return {
			group,
			planned,
			previousCompleted: count("retained") + count("lost"),
			currentCompleted: completed,
			recovered: count("recovered"),
			lost: count("lost"),
			retained: count("retained"),
			unavailable: count("unavailable"),
			recoveredHits: groupRows.filter((r) => r.transition === "recovered" && r.current.top3).length,
			lostHits: groupRows.filter((r) => r.transition === "lost" && r.previous.top3).length,
		};
	});
	const primary = rows.filter((r) => r.group !== "R");
	return {
		primary: {
			planned: primary.length,
			previousCompleted: primary.filter((r) => r.previous.status === "completed").length,
			currentCompleted: primary.filter((r) => r.current.status === "completed").length,
			recovered: primary.filter((r) => r.transition === "recovered").length,
			lost: primary.filter((r) => r.transition === "lost").length,
		},
		groups,
		rows,
	};
}

function toolExposure(main: Study, queried: Study) {
	const comparison = queried.pairs.find((p) => p.pair === "C/C-first");
	assert(comparison);
	const rows = queried.tools.rows.map(({ caseId, lookups, changed, firstStatus, finalStatus, reason }, i) => {
		const pair = comparison.rows[i];
		const rank = queried.ranking[i];
		const blocked =
			!lookups && finalStatus === "failed" && (reason === "invalid_selector" || reason === "lookup_refused");
		if (!lookups && !blocked) {
			assert(
				firstStatus === finalStatus && !changed && pair.baseDecision === pair.nextDecision,
				"control_not_reused",
			);
		}
		return {
			caseId,
			lookups,
			state: lookups ? "queried" : blocked ? reason : "reused",
			controlStatus: firstStatus,
			finalStatus,
			reason,
			paired: lookups > 0 && changed !== null,
			changed: lookups ? changed : null,
			poolLines: rank.distinctLines,
			first: main.ranking[i].first?.map((s) => s.lineRank) ?? null,
			control: rank.first?.map((s) => s.lineRank) ?? null,
			final: rank.final?.map((s) => s.lineRank) ?? null,
		};
	});
	const exposed = rows.filter((r) => r.lookups > 0);
	return {
		planned: rows.length,
		lookups: queried.tools.lookups,
		queried: exposed.length,
		reused: rows.filter((r) => r.state === "reused").length,
		invalidSelector: rows.filter((r) => r.state === "invalid_selector").length,
		lookupRefused: rows.filter((r) => r.state === "lookup_refused").length,
		paired: exposed.filter((r) => r.paired).length,
		incomplete: exposed.filter((r) => !r.paired).length,
		changed: exposed.filter((r) => r.changed).length,
		unchanged: exposed.filter((r) => r.changed === false).length,
		outsidePool: queried.pool.added,
		rows,
	};
}

function compare(study: Study, source: string, name = source, only?: Set<string>) {
	const pair = study.pairs.find((p) => p.pair === source);
	assert(pair);
	const rows = pair.rows.filter((r) => !only || only.has(r.caseId)).map(observation);
	const common = rows.filter((r) => r.common);
	return {
		pair: name,
		kind: pair.kind,
		rows,
		planned: summarize(rows),
		common: summarize(common),
		paired: summarize(common.filter((r) => r.transition === "retained")),
		tsNamed: source === "B/A" ? summarize(common.filter((r) => r.tsNamed)) : null,
	};
}

function observation(r: Comparison["rows"][number]) {
	return {
		caseId: r.caseId,
		upstream: r.upstream,
		common: r.common,
		tsNamed: r.tsNamed,
		transition: transition(r.baseStatus, r.nextStatus),
		baseStatus: r.baseStatus,
		nextStatus: r.nextStatus,
		baseDecision: r.baseDecision,
		nextDecision: r.nextDecision,
		// The frozen scorer withholds false-positive sets on partial labels, including partial negatives.
		complete: r.addedErrors !== null,
		baseTop3: r.baseTop3,
		nextTop3: r.nextTop3,
		result: r.result,
		gainedLines: r.gainedLines,
		lostLines: r.lostLines,
		gainedSites: r.gainedSites,
		lostSites: r.lostSites,
		addedErrors: r.addedErrors,
		extraFalseConfirmation: r.extraFalseConfirmation,
		baseIssues: r.baseIssues,
		nextIssues: r.nextIssues,
	};
}

function summarize(rows: Observation[]) {
	const lines = (set: Observation[]) => ({
		cases: set.length,
		gainedLines: set.flatMap((r) => r.gainedLines).length,
		lostLines: set.flatMap((r) => r.lostLines).length,
		gainedSites: set.flatMap((r) => r.gainedSites).length,
		lostSites: set.flatMap((r) => r.lostSites).length,
	});
	const wins = rows.filter((r) => r.result === "win"),
		losses = rows.filter((r) => r.result === "loss");
	const ties = rows.filter((r) => r.result === "tie").length;
	const eligible = wins.length + ties + losses.length;
	const upstreams = Map.groupBy(
		rows.filter((r) => r.result !== null),
		(r) => r.upstream,
	);
	const rates = [...upstreams.values()].map(
		(unit) => unit.reduce((total, r) => total + Number(r.nextTop3) - Number(r.baseTop3), 0) / unit.length,
	);
	return {
		...lines(rows),
		baseCompleted: rows.filter((r) => r.baseStatus === "completed").length,
		nextCompleted: rows.filter((r) => r.nextStatus === "completed").length,
		bothCompleted: rows.filter((r) => r.transition === "retained").length,
		complete: lines(rows.filter((r) => r.complete)),
		partial: lines(rows.filter((r) => !r.complete)),
		eligible,
		baseHits: rows.filter((r) => r.baseTop3).length,
		nextHits: rows.filter((r) => r.nextTop3).length,
		macroNetRate: {
			upstreams: rates.length,
			value: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null,
		},
		wins: wins.length,
		ties,
		losses: losses.length,
		net: eligible ? wins.length - losses.length : null,
		coverageWins: wins.filter((r) => r.transition === "recovered").length,
		coverageLosses: losses.filter((r) => r.transition === "lost").length,
		extraFalseConfirmations: rows.filter((r) => r.extraFalseConfirmation).length,
		addedErrors: rows.flatMap((r) => r.addedErrors ?? []).length,
	};
}
