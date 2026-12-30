// Derive the offline decision record without running the target or reading labels.
import assert from "node:assert/strict";
import type { experiment } from "./experiment.ts";
import { type Action, budget, order, policyId } from "./policy.ts";

type Report = ReturnType<typeof experiment>;
type Search = Report["pairs"][number]["M0"]["dev"];

const hypotheses: Record<Action, string> = {
	releaseOrder: "Promote existing calls mentioned in release notes without changing the pool",
	commonJsCalls: "Recover calls through unambiguous local require bindings without additional false bindings",
	formatRisk: "Flag production CommonJS to ESM transitions without additional false warnings",
};

function trace(search: Search) {
	return {
		selected: policyId(search.policy),
		first: search.first,
		candidates: search.attempts.map(({ parent, candidate, action, result }) => ({
			parent,
			candidate,
			change: { key: action, from: false, to: true },
			hypothesis: hypotheses[action],
			outcome: result.outcome,
			reasons: result.outcome === "incomplete" ? ["incomplete"] : result.reasons,
		})),
	};
}

export function audit(report: Report) {
	const { pairs, summary, m1, m1Locked, retained, history } = report;
	const overall = summary[0];
	const incomplete = pairs.some(
		(row) =>
			row.M0.dev.incomplete ||
			row.M0.heldOut.outcome === "incomplete" ||
			row.M1?.dev.incomplete ||
			row.M1?.heldOut.outcome === "incomplete" ||
			row.fixed.some((control) => control.result.outcome === "incomplete"),
	);
	const status = !m1Locked
		? "not_locked"
		: incomplete
			? "incomplete"
			: !overall.planned || overall.M1 === null
				? "no_comparison"
				: overall.M1 === overall.M0
					? "tie"
					: overall.M1 > overall.M0
						? "synthetic_gain"
						: "negative_transfer";
	assert.equal(retained, status === "synthetic_gain" ? "M1" : "M0", "decision_drift");
	const fixed = (pairs[0]?.fixed ?? []).map(({ arm }) => {
		const rows = pairs.flatMap((row) => row.fixed.filter((control) => control.arm === arm));
		assert.equal(rows.length, pairs.length, "missing_control");
		return {
			arm,
			planned: rows.length,
			accepted: rows.filter((row) => row.result.outcome === "accepted").length,
			incomplete: rows.filter((row) => row.result.outcome === "incomplete").length,
			wallMs: rows.reduce((sum, row) => sum + row.cost.wallMs, 0),
		};
	});
	// Prefixes use only observed development attempts. No extra holdout is opened.
	const development = Array.from({ length: budget.candidates }, (_, i) => {
		const count = (arm: "M0" | "M1") =>
			pairs.filter((row) => {
				const dev = row[arm]?.dev;
				return dev && !dev.incomplete && dev.first && dev.first.attempt <= i + 1;
			}).length;
		return { candidates: i + 1, planned: pairs.length, M0: count("M0"), M1: m1Locked ? count("M1") : null };
	});
	return {
		scope: report.scope,
		independent: false,
		livePromotion: false,
		retained,
		status,
		window: history.map((row) => row.group),
		signal: m1.signal,
		learnedOrder: order(
			m1.counts.map((row) => row.action),
			m1.signal,
			m1,
		),
		development,
		fixed,
		pairs: pairs.map((row) => ({
			group: row.group,
			primary: row.primary,
			M0: trace(row.M0.dev),
			M1: row.M1 && trace(row.M1.dev),
		})),
	};
}
