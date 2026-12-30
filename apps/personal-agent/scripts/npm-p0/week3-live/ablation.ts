// Compare sealed model stages with the same line, binding and denominator rules as the development run.
import assert from "node:assert/strict";
import { type Group, type Label, type Prediction, type ScoreInput, type Site, score } from "../week3/score.ts";

type Comparison = ReturnType<typeof score>["pairs"][number];
type Stage = Group | "C-first";
type Trial = ReturnType<typeof trial>;

/** Attribute observed changes and cumulative spend once per case without calling a model or a project. */
export function ablation(
	inputs: ScoreInput[],
	labels: Label[],
	rows: Prediction[],
	first: Prediction[],
	lookup: number[],
) {
	assert(rows.length === inputs.length * 6 && lookup.length === inputs.length, "incomplete_plan");
	assert(first.length === inputs.length && first.every((r) => r.group === "C"), "first_stage");
	const main = score(inputs, rows, labels);
	const b = rows.filter((r) => r.group === "B");
	const c = rows.filter((r) => r.group === "C");
	// Both rankings answer the static question. Project the earlier one into the baseline slot only for this contrast.
	const initial = score(inputs, [...b, ...first], labels);
	const rerank = score(inputs, [...first.map((p) => ({ ...p, group: "B" as const })), ...c], labels);
	const pairs = [
		contrast(main, "C", "B"),
		contrast(initial, "C-first", "B"),
		contrast(rerank, "C", "C-first"),
		contrast(main, "E", "C"),
		contrast(main, "E", "D"),
		contrast(main, "B", "A"),
		contrast(main, "R", "B"),
	];
	const trials = inputs.map(({ caseId }, i) => trial(caseId, rows, first, lookup[i]));
	const tools = trials.map((t) => t.tools);
	const count = (state: Trial["tools"]["state"]) => tools.filter((r) => r.state === state).length;
	const cost = trials.map((t) => t.cost);
	const ranked = trials.filter((t) => t.ranking.final !== null);
	return {
		pairs,
		ranking: trials.map((t) => t.ranking),
		pool: { completed: ranked.length, added: ranked.flatMap((t) => t.ranking.addedToPool ?? []).length },
		tools: {
			rows: tools,
			lookups: tools.reduce((n, r) => n + r.lookups, 0),
			counts: {
				notRun: count("not_run"),
				failed: count("failed"),
				noLookup: count("no_lookup"),
				unchanged: count("unchanged"),
				changed: count("changed"),
			},
		},
		cost: {
			rows: cost,
			total: {
				proposal: total(cost.map((r) => r.proposal)),
				firstRanking: total(cost.map((r) => r.firstRanking)),
				afterFirst: total(cost.map((r) => r.afterFirst)),
				explanation: total(cost.map((r) => r.explanation)),
				model: total(cost.map((r) => r.model)),
				staticMs: sum(cost.map((r) => r.staticMs)),
				ruleExtraMs: sum(cost.map((r) => r.ruleExtraMs)),
				executionMs: sum(cost.map((r) => r.executionMs)),
			},
		},
		notes: [
			"计划保留全部题。共同支持要求两侧均尝试，含失败和超时。命中题胜负只计相应类型标注完整的正例，已知行增减也列部分标注。",
			"C 只能从 B 池选择至多三个不同源码行。gainedLines 和 lostLines 比较前三，gainedSites 和 lostSites 比较输出集合。未选中不代表从索引删除。池外 ID 拒绝。",
			"A、C 首排、C 终答、E 是同一模型任务累计。阶段按差值归账，未跑阶段沿用之前累计。补查后的增量含终答，无法单独识别工具的因果效应。",
			"B 和 R 是静态处理时间，D 是隔离执行时间。E 复用 D 日志。deltaModelMs 只比较模型时间，异类时钟的 deltaMs 留空。费用按传入的微元记录，未知为 null。",
		],
	};
}

function contrast(result: ReturnType<typeof score>, next: Stage, base: Stage) {
	const id = next === "C-first" || base === "C-first" ? "C/B" : `${next}/${base}`;
	const pair = result.pairs.find((p) => p.pair === id);
	assert(pair);
	const clock = (stage: Stage) => (stage === "D" ? "execution" : stage === "B" || stage === "R" ? "static" : "model");
	const nextClock = clock(next),
		baseClock = clock(base);
	const records = pair.rows.map((r) => ({
		...r,
		deltaMs: nextClock === baseClock ? r.deltaMs : null,
		deltaModelMs: subtract(nextClock === "model" ? r.nextMs : 0, baseClock === "model" ? r.baseMs : 0),
	}));
	const common = records.filter((r) => r.common);
	function summarize(rows: typeof records, counts: Comparison["planned"]) {
		const coverage = (key: "baseStatus" | "nextStatus") => {
			const completed = rows.filter((r) => r[key] === "completed").length;
			return { completed, total: rows.length, value: rows.length ? completed / rows.length : null };
		};
		return {
			...counts,
			baseCoverage: coverage("baseStatus"),
			nextCoverage: coverage("nextStatus"),
			baseHits: rows.filter((r) => r.baseTop3).length,
			nextHits: rows.filter((r) => r.nextTop3).length,
			gainedLines: rows.flatMap((r) => r.gainedLines).length,
			lostLines: rows.flatMap((r) => r.lostLines).length,
			baseMicroCny: sum(rows.map((r) => r.baseMicroCny)),
			nextMicroCny: sum(rows.map((r) => r.nextMicroCny)),
			deltaMs: nextClock === baseClock ? counts.deltaMs : null,
			deltaModelMs: sum(rows.map((r) => r.deltaModelMs)),
		};
	}
	return {
		pair: `${next}/${base}`,
		kind: pair.kind,
		baseClock,
		nextClock,
		rows: records,
		planned: summarize(records, pair.planned),
		common: summarize(common, pair.common),
		tsNamed: pair.tsNamed
			? summarize(
					common.filter((r) => r.tsNamed),
					pair.tsNamed,
				)
			: null,
	};
}

function trial(caseId: string, rows: Prediction[], first: Prediction[], lookups: number) {
	assert(Number.isSafeInteger(lookups) && lookups >= 0, "invalid_lookup_count");
	const find = (group: Group) => {
		const found = rows.find((r) => r.caseId === caseId && r.group === group);
		assert(found, "missing_stage");
		return found;
	};
	const start = first.find((p) => p.caseId === caseId);
	assert(start, "missing_first");
	const a = find("A"),
		b = find("B"),
		c = find("C"),
		d = find("D"),
		e = find("E"),
		rules = find("R");
	const pool = b.sites;
	const lines = pool.filter((s, i) => pool.findIndex((other) => sameLine(s, other)) === i);
	const initial = selection(start, pool, lines),
		final = selection(c, pool, lines);
	const addedToPool = final?.filter((r) => r.bindingRank === 0).map((r) => r.site) ?? null;
	assert(!addedToPool?.length && !initial?.some((r) => r.bindingRank === 0), "outside_pool");
	const afterFirst = increment(c, start);
	const changed =
		initial && final
			? initial.length !== final.length || initial.some((s, i) => s.bindingRank !== final[i].bindingRank)
			: null;
	const failed = [start, c].some((r) => r.status === "failed" || r.status === "timeout");
	const state = failed
		? "failed"
		: changed === null
			? "not_run"
			: !lookups
				? "no_lookup"
				: changed
					? "changed"
					: "unchanged";
	return {
		ranking: {
			caseId,
			poolSize: pool.length,
			distinctLines: lines.length,
			top: lines.slice(0, 3),
			first: initial,
			final,
			addedToPool,
		},
		tools: {
			caseId,
			lookups,
			state,
			changed,
			firstStatus: start.status,
			finalStatus: c.status,
			reason: c.reason,
			...afterFirst,
		},
		cost: {
			caseId,
			proposal: { ms: a.ms, microCny: a.microCny },
			firstRanking: increment(start, a),
			afterFirst,
			explanation: increment(e, c),
			model: { ms: e.ms, microCny: e.microCny },
			staticMs: b.ms,
			ruleExtraMs: subtract(rules.ms, b.ms),
			executionMs: d.ms,
		},
	};
}

function sameLine(a: Site, b: Site) {
	return a.file === b.file && a.line === b.line;
}

function selection(row: Prediction, pool: Site[], lines: Site[]) {
	if (row.status !== "completed") return null;
	assert(row.sites.length <= 3, "too_many_sites");
	return row.sites.map((s, i) => {
		assert(row.sites.findIndex((r) => sameLine(s, r)) === i, "repeated_line");
		const index = pool.findIndex(
			(r) =>
				sameLine(r, s) &&
				r.kind === s.kind &&
				r.column === s.column &&
				r.entry === s.entry &&
				r.exportName === s.exportName &&
				r.members.length === s.members.length &&
				r.members.every((name, j) => name === s.members[j]),
		);
		return { site: s, bindingRank: index + 1, lineRank: lines.findIndex((r) => sameLine(r, s)) + 1 };
	});
}

function subtract(next: number | null, base: number | null) {
	return next === null || base === null ? null : next - base;
}

function increment(next: Prediction, base: Prediction) {
	const ms = subtract(next.ms, base.ms);
	const microCny = subtract(next.microCny, base.microCny);
	assert((ms === null || ms >= 0) && (microCny === null || microCny >= 0), "cumulative_cost");
	return { ms, microCny };
}

function sum(values: (number | null)[]) {
	let n = 0;
	for (const value of values) {
		if (value === null) return null;
		n += value;
	}
	return n;
}

function total(costs: Pick<Prediction, "ms" | "microCny">[]) {
	return { ms: sum(costs.map((c) => c.ms)), microCny: sum(costs.map((c) => c.microCny)) };
}
