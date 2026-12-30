// Add rule and first-pass contrasts to the original scorer, with independently supported outcomes only.
import assert from "node:assert/strict";
import { type Label, type Prediction, type ScoreInput, score } from "../week3/score.ts";
import { ablation } from "../week3-live/ablation.ts";

export function evaluate(
	inputs: (ScoreInput & { language: string })[],
	rows: Prediction[],
	labels: Label[],
	first: Prediction[],
	lookup: number[],
) {
	const main = score(inputs, rows, labels);
	const study = ablation(inputs, labels, rows, first, lookup);
	const rules = rows.filter((p) => p.group === "R").map((p) => ({ ...p, group: "B" as const }));
	const control = score(inputs, [...rules, ...rows.filter((p) => p.group === "C")], labels).pairs.find(
		(p) => p.pair === "C/B",
	);
	assert(control);
	const pairs = [...study.pairs, { ...control, pair: "C/R" }].map((pair) => {
		const changes = pair.rows.map((r) => {
			const old = r.baseDecision === "risk" || r.baseDecision === "regression";
			const current = r.nextDecision === "risk" || r.nextDecision === "regression";
			const known = labels.find((l) => l.caseId === r.caseId);
			return {
				caseId: r.caseId,
				common: r.common,
				result: r.result,
				added: r.gainedLines.length,
				lost: r.lostLines.length,
				falseDelta: known?.independent && known.outcome === "passed" ? Number(current) - Number(old) : null,
				deltaMicroCny: r.deltaMicroCny,
			};
		});
		return { pair: pair.pair, planned: pair.planned, common: pair.common, changes };
	});
	const e = main.groups.find((g) => g.group === "E");
	assert(e);
	const count = e.impact;
	const valid = count.regression.total === 10 && count.passed.total === 10 && count.insufficient.total === 4;
	const gaps = main.rows.filter(
		(r) =>
			r.group === "E" &&
			r.truth === "insufficient" &&
			r.status === "completed" &&
			r.decision === "unknown" &&
			r.reason?.startsWith("gap:") &&
			r.reason.slice(4).trim(),
	).length;
	const targets = main.groups.flatMap((g) =>
		g.top3
			.filter((s) => s.kind === "call")
			.map((s) => ({
				group: g.group,
				met: s.rate.denominator >= 8 && s.rate.value !== null ? s.rate.value >= 0.75 : null,
			})),
	);
	const breakdown = (key: "language" | "upstream") =>
		[...Map.groupBy(inputs, (i) => i[key])].map(([name, items]) => {
			const set = new Set(items.map((i) => i.caseId));
			const metrics = score(
				items,
				rows.filter((r) => set.has(r.caseId)),
				labels.filter((l) => set.has(l.caseId)),
			);
			return {
				name,
				tasks: set.size,
				groups: metrics.groups.map((g) => ({
					group: g.group,
					call: g.top3.find((t) => t.kind === "call")?.rate,
					recall: g.impact.recall,
					falseConfirmations: g.impact.falseConfirmations,
				})),
			};
		});
	return {
		groups: main.groups,
		pairs,
		ranking: study.ranking,
		tools: study.tools,
		cost: study.cost,
		blind: main.blind,
		language: breakdown("language"),
		upstream: breakdown("upstream"),
		targets,
		execution: {
			recall: count.recall,
			falseConfirmation: {
				numerator: count.falseConfirmations,
				denominator: count.passed.total,
				value: count.passed.total ? count.falseConfirmations / count.passed.total : null,
			},
			coverage: count.coverage,
			gaps,
			met: valid
				? count.regression.positive >= 8 &&
					count.falseConfirmations <= 1 &&
					count.coverage.numerator >= 16 &&
					gaps === 4
				: null,
		},
	};
}
