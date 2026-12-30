// Defines the shared single-field actions and M0's fixed ordering.
import assert from "node:assert/strict";

export const actions = ["releaseOrder", "formatRisk", "commonJsCalls"] as const;
export type Action = (typeof actions)[number];
export type Policy = Readonly<Record<Action, boolean>>;
export const p0: Policy = { releaseOrder: false, formatRisk: false, commonJsCalls: false };

export function fixedOrder(applicable: readonly Action[]) {
	return actions.filter((action) => applicable.includes(action));
}

export function enable(parent: Policy, action: Action): Policy {
	assert(!parent[action], "unchanged_policy");
	return { ...parent, [action]: true };
}

export function policyId(policy: Policy) {
	return actions.filter((action) => policy[action]).join("+") || "P0";
}
