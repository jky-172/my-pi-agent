// Apply the two gates to complete, sealed predictions. Only the paired unit changes between A and B.
import assert from "node:assert/strict";
import { compareDevelopment, type DevelopmentRow } from "./comparison.ts";
import { type PairCounts, paired } from "./paired.ts";
import type { Sample } from "./practice.ts";
import type { Side } from "./transfer.ts";

type Comparison = ReturnType<typeof compareDevelopment>;
type Complete = { kind: "complete"; initial: Comparison; inherited: Comparison };
export type GroupOutcome = Complete | { kind: "missing" };
type Status = "incomplete" | "regression" | "insufficient" | "pass";

/** A partial batch must never open labels to produce a smaller, apparently complete denominator. */
export function incomplete(total: number) {
	return {
		status: "incomplete" as const,
		pairs: paired({ wins: 0, losses: 0, bothHit: 0, bothMiss: 0, missing: total }),
	};
}

/** A compares fixed H and G. Extra sites and tied projects never increase the sample size. */
export function decideA(samples: Sample[], human: DevelopmentRow[], learned: DevelopmentRow[]) {
	const comparison = compareDevelopment(samples, human, learned);
	const { wins, losses, bothHit, bothMiss, regressed } = comparison;
	const pairs = paired({ wins, losses, bothHit, bothMiss, missing: 0 });
	return { status: decision(pairs, regressed), pairs, comparison };
}

/** B records each side's success against H before pairing the two binary outcomes. */
export function decideB(windows: readonly { groups: number }[], outcomes: GroupOutcome[]) {
	assert.equal(
		outcomes.length,
		windows.reduce((n, w) => n + w.groups, 0),
		"window_quota",
	);
	const total = counts();
	const initial = summary();
	const inherited = summary();
	let index = 0;
	const directions = windows.map(({ groups }) => {
		const window = counts();
		for (let i = 0; i < groups; i++) {
			const outcome = outcomes[index++];
			if (outcome.kind === "missing") {
				window.missing++;
				total.missing++;
				continue;
			}
			assert.deepEqual(outcome.initial.base, outcome.inherited.base, "different_human");
			const left = record("initial", initial, outcome);
			const right = record("inherited", inherited, outcome);
			const field = right ? (left ? "bothHit" : "wins") : left ? "losses" : "bothMiss";
			window[field]++;
			total[field]++;
		}
		return { ...window, groups, net: window.missing ? null : (window.wins - window.losses) / groups };
	});
	const pairs = paired(total);
	const regressed = initial.violations + inherited.violations > 0;
	return { status: decision(pairs, regressed), pairs, initial, inherited, directions };
}

function decision(pairs: ReturnType<typeof paired>, regressed: boolean): Status {
	if (pairs.missing) return "incomplete";
	if (regressed) return "regression";
	return pairs.meetsThreshold ? "pass" : "insufficient";
}

function counts(): PairCounts {
	return { wins: 0, losses: 0, bothHit: 0, bothMiss: 0, missing: 0 };
}

function summary() {
	return {
		successes: 0,
		violations: 0,
		ordinary: 0,
		ordinaryErrors: 0,
		boundary: 0,
		boundaryErrors: 0,
		lostTop3: 0,
		lostStrict: 0,
		addedErrors: 0,
		addedFalseRisk: 0,
		lostRisk: 0,
	};
}

function record(side: Side, result: ReturnType<typeof summary>, outcome: Complete) {
	const row = outcome[side];
	result.successes += Number(row.improved);
	result.violations += Number(row.regressed);
	result.lostTop3 += row.losses;
	result.lostStrict += row.strictLost;
	result.addedErrors += row.addedErrors;
	result.addedFalseRisk += row.addedFalseRisk;
	result.lostRisk += row.lostRisk;
	for (const key of ["ordinary", "ordinaryErrors", "boundary", "boundaryErrors"] as const)
		result[key] += row.next[key];
	return row.improved;
}
