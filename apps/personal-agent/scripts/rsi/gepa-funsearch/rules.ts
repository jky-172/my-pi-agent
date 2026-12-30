// The development worker interprets small data rules. Only the host can supply new locations.
import assert from "node:assert/strict";
import type { rank } from "../../../src/analysis/call-index.ts";
import type { Observation } from "../policy.ts";
import type { BindingKind } from "./bindings.ts";

export type Rule = { bindings: readonly BindingKind[]; order: "rank" | "callsFirst" };
type Ranked = ReturnType<typeof rank>["ranked"];

const kinds = ["var", "direct", "alias"] as const;

/** Each pair differs only in ordering, so the worker can seal both with one pool of sites. */
export const humanPairs = [
	pair("original", "order", { bindings: [], order: "rank" }),
	pair("combined", "bindings", { bindings: kinds, order: "callsFirst" }),
];

function pair(id: string, other: string, rule: Rule) {
	return { primary: { id, rule }, alternate: { id: other, rule: alternateRule(rule) } };
}

function alternateRule(rule: Rule): Rule {
	return { bindings: rule.bindings, order: rule.order === "rank" ? "callsFirst" : "rank" };
}

type Result = { id: string; knownTop3: number; knownSites: number; regressed: boolean };

/** Select one fixed version on a separate selection set. Never select per project or on the two regressions. */
export function selectHuman(scores: readonly Result[]) {
	const menu = humanPairs.flatMap(({ primary, alternate }) => [primary, alternate]);
	assert.deepEqual(
		scores.map((s) => s.id),
		menu.map((s) => s.id),
		"incomplete_menu",
	);
	assert(!scores[0].regressed, "invalid_original");
	const eligible = menu.flatMap(({ id, rule }, i) => {
		const score = scores[i];
		const conditions = rule.bindings.length + Number(rule.order !== "rank");
		return score.regressed ? [] : [{ id, rule, conditions, score }];
	});
	// Stable order preserves the parent on a tie, then the predeclared menu order.
	return eligible.sort(
		(a, b) =>
			b.score.knownTop3 - a.score.knownTop3 ||
			b.score.knownSites - a.score.knownSites ||
			a.conditions - b.conditions,
	)[0];
}

/** Reject unregistered fields, arbitrary strings and redundant permutations at the proposal boundary. */
export function readRule(value: unknown): Rule {
	assert(value && typeof value === "object");
	assert.deepEqual(Object.keys(value).sort(), ["bindings", "order"], "rule_fields");
	assert("bindings" in value && "order" in value);
	const { bindings, order } = value;
	assert(order === "rank" || order === "callsFirst", "rule_order");
	assert(Array.isArray(bindings) && bindings.length <= kinds.length, "rule_bindings");
	const enabled = kinds.filter((kind) => bindings.includes(kind));
	assert.deepEqual(bindings, enabled, "rule_bindings");
	return { bindings: enabled, order };
}

/** Preserve risk tiers and the original relative order within each tier and kind. */
export function ordered(pool: Ranked, rule: Rule) {
	if (rule.order === "rank") return pool;
	return [...pool].sort(
		(a, b) => Number(!!b.risk) - Number(!!a.risk) || Number(b.kind === "call") - Number(a.kind === "call"),
	);
}

/** Encode the second fixed order as a permutation, without sending the project or pool twice. */
export function pairOrders(pool: Ranked, rule: Rule) {
	const sites = ordered(pool, rule);
	const alternate = ordered(pool, alternateRule(rule));
	return { sites, alternate: alternate.map((s) => s.id) };
}

/** Validate a paired receipt on the wire and expand only the requested order on readback. */
export function unpack(row: Observation, side: "primary" | "alternate"): Observation {
	const wire: unknown = row;
	assert(wire && typeof wire === "object" && "alternate" in wire);
	const ids = wire.alternate;
	const { applicable, risk, sites } = row;
	assert(Array.isArray(ids) && ids.length === sites.length && new Set(ids).size === ids.length, "permutation");
	const byId = new Map<string, Observation["sites"][number]>();
	for (const site of sites) {
		const raw: unknown = site;
		assert(raw && typeof raw === "object" && "id" in raw && typeof raw.id === "string");
		byId.set(raw.id, site);
	}
	const other = ids.map((id: unknown) => {
		const site = typeof id === "string" && byId.get(id);
		assert(site, "foreign_id");
		return site;
	});
	return { applicable, risk, sites: side === "primary" ? sites : other };
}
