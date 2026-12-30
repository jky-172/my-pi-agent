// Defines the offline action library and the frozen M0 and learned M1 order.
import assert from "node:assert/strict";
import type { Client } from "../../src/analysis/call-index.ts";
import { type Action, actions, fixedOrder } from "../../src/evolution/policy.ts";
import type { Site } from "../npm-p0/week3/score.ts";

export { type Action, actions, enable, type Policy, p0, policyId } from "../../src/evolution/policy.ts";
export const budget = { candidates: 2, repetitions: 1, wallMs: 300_000, retries: 0, modelRequests: 0, externalRuns: 0 };

export type Input = {
	name: string;
	client: Client;
	before: [string, string][];
	after: [string, string][];
	bodies: string[];
};
export type Observation = {
	sites: Site[];
	risk: boolean;
	applicable: Action[];
};
export type Signal = "require_gap" | "other";
export type History = {
	group: string;
	signal: Signal;
	applicable: Action[];
	action: Action;
	outcome: "accepted" | "rejected" | "tie" | "incomplete";
	improved: number;
	degraded: number;
	wallMs: number;
};

export function learn(history: readonly History[]) {
	const signal: Signal = "require_gap";
	const seen = new Map<string, Set<Action>>();
	const counts = actions.map((action) => {
		const rows = history.filter((row) => row.signal === signal && row.action === action);
		const groups: string[] = [];
		let wins = 0;
		for (const row of rows) {
			assert(row.applicable.includes(action), "inapplicable_history");
			let tried = seen.get(row.group);
			if (!tried) {
				tried = new Set();
				seen.set(row.group, tried);
			}
			assert(!tried.has(action), "duplicate_history");
			tried.add(action);
			if (row.outcome === "incomplete" || row.applicable.length < 2) continue;
			groups.push(row.group);
			if (row.outcome === "accepted") wins++;
		}
		return { action, groups, n: groups.length, wins, probability: (wins + 1) / (groups.length + 2) };
	});
	return { id: "M1", parent: "M0", signal, counts } as const;
}

export function order(applicable: Action[], signal: Signal, model?: ReturnType<typeof learn>) {
	const fixed = fixedOrder(applicable);
	if (!model || model.signal !== signal || fixed.length < 2) return fixed;
	const stats = model.counts.filter((row) => fixed.includes(row.action));
	if (stats.some(({ n }) => n < 3)) return fixed;
	// Stable sort preserves M0 on equal smoothed rates.
	return stats.sort((a, b) => b.probability - a.probability).map(({ action }) => action);
}
