// Scores sealed static observations and applies the predeclared development gate.
import assert from "node:assert/strict";
import { type Label, type Prediction, type Site, score } from "../npm-p0/week3/score.ts";
import type { Expected, Group } from "./fixtures.ts";
import type { Input, Observation } from "./policy.ts";

export type Cell =
	| { kind: "complete"; rows: Observation[]; wallMs: number; cpuUs: number; peakKiB: number }
	| { kind: "failed"; reason: "timeout" | "worker_failed" | "interrupted" | "budget"; wallMs: number };

export function judge(
	primary: Group["primary"],
	inputs: Input[],
	labels: Record<string, Expected>,
	base: Cell,
	next: Cell,
) {
	if (base.kind === "failed" || next.kind === "failed") return { outcome: "incomplete", base, next } as const;
	assert.equal(base.rows.length, inputs.length, "missing_baseline");
	assert.equal(next.rows.length, inputs.length, "missing_candidate");
	const plan = inputs.map(({ name, client }) => ({ caseId: client.snapshot, upstream: name, from: "1", to: "2" }));
	const gold: Label[] = plan.map(({ caseId }) => {
		assert(Object.hasOwn(labels, caseId), "missing_label");
		return {
			caseId,
			sites: labels[caseId].calls,
			complete: ["call"],
			outcome: "insufficient",
			review: "pending",
			independent: false,
			evidence: [],
		};
	});
	function predictions(cell: Extract<Cell, { kind: "complete" }>, group: "B" | "R"): Prediction[] {
		return cell.rows.map(({ sites, risk }, index) => {
			return {
				group,
				caseId: plan[index].caseId,
				sites,
				status: "completed",
				decision: risk ? "risk" : "unknown",
				reason: null,
				claims: [],
				ms: null,
				microCny: 0,
			};
		});
	}
	const scored = score(plan, [...predictions(base, "B"), ...predictions(next, "R")], gold);
	const left = scored.rows.filter((row) => row.group === "B");
	const right = scored.rows.filter((row) => row.group === "R");
	const rows = plan.map(({ caseId, upstream }, i) => {
		const prior = left[i].locations.find((location) => location.kind === "call");
		const after = right[i].locations.find((location) => location.kind === "call");
		assert(prior?.strict && prior.extras && after?.strict && after.extras, "incomplete_truth");
		const risk = labels[caseId].risk;
		const beforeRisk = base.rows[i].risk;
		const afterRisk = next.rows[i].risk;
		return {
			caseId,
			upstream,
			risk,
			base: { top3: prior.top3, strict: prior.strict, risk: beforeRisk },
			next: { top3: after.top3, strict: after.strict, risk: afterRisk },
			addedErrors: after.extras.filter((site) => !prior.extras?.some((p) => sameBinding(site, p))),
			addedHits: after.known.filter((site) => !prior.known.some((p) => sameBinding(site, p))),
			lostHits: prior.known.filter((site) => !after.known.some((p) => sameBinding(site, p))),
			falseRisk: !risk && afterRisk && !beforeRisk,
			lostRisk: risk && beforeRisk && !afterRisk,
		};
	});
	const positives = rows.filter((row) => (primary === "callTop3" ? row.base.top3 !== null : row.risk));
	const primaryHit = (arm: (typeof rows)[number]["base"]) => (primary === "callTop3" ? arm.top3 === true : arm.risk);
	const improved = positives.filter((row) => primaryHit(row.next) && !primaryHit(row.base)).length;
	const degraded = positives.filter((row) => primaryHit(row.base) && !primaryHit(row.next)).length;
	const reasons: string[] = [];
	if (!positives.length || positives.length === rows.length) reasons.push("missing_positive_or_control");
	if (rows.some((r) => r.addedErrors.length || r.falseRisk)) reasons.push("new_false_positive");
	if (degraded || rows.some((r) => r.lostHits.length || r.lostRisk || (r.base.top3 && !r.next.top3)))
		reasons.push("lost_true_positive");
	const outcome: "rejected" | "accepted" | "tie" = reasons.length ? "rejected" : improved ? "accepted" : "tie";
	function metrics(arm: "base" | "next") {
		const tp = rows.reduce((sum, row) => sum + row[arm].strict.tp, 0);
		const fp = rows.reduce((sum, row) => sum + row[arm].strict.fp, 0);
		const fn = rows.reduce((sum, row) => sum + row[arm].strict.fn, 0);
		const flagged = rows.filter((row) => row[arm].risk);
		const risks = flagged.filter((row) => row.risk).length;
		const calls = rows.filter((row) => row[arm].top3 !== null);
		const upstreams = new Map<string, boolean[]>();
		for (const row of positives) {
			const results = upstreams.get(row.upstream) ?? [];
			results.push(primaryHit(row[arm]));
			upstreams.set(row.upstream, results);
		}
		return {
			primary: rate(positives.filter((row) => primaryHit(row[arm])).length, positives.length),
			upstreamMacro: upstreams.size
				? [...upstreams.values()].reduce((sum, hits) => sum + hits.filter(Boolean).length / hits.length, 0) /
					upstreams.size
				: null,
			callTop3: rate(calls.filter((row) => row[arm].top3).length, calls.length),
			strict: { tp, fp, fn, precision: rate(tp, tp + fp), recall: rate(tp, tp + fn) },
			format: {
				precision: rate(risks, flagged.length),
				recall: rate(risks, rows.filter((row) => row.risk).length),
				coverage: rate(flagged.length, rows.length),
				abstentions: rows.length - flagged.length,
			},
		};
	}
	return { outcome, reasons, improved, degraded, rows, metrics: { base: metrics("base"), next: metrics("next") } };
}

function rate(numerator: number, denominator: number) {
	return { numerator, denominator, value: denominator ? numerator / denominator : null };
}

function sameBinding(a: Site, b: Site) {
	return (
		a.file === b.file &&
		a.line === b.line &&
		a.column === b.column &&
		a.kind === b.kind &&
		a.entry === b.entry &&
		a.exportName === b.exportName &&
		a.members.length === b.members.length &&
		a.members.every((name, i) => name === b.members[i])
	);
}
