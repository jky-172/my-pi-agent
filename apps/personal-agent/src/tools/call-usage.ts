// The host supplies a verified call index. A model may ask about a symbol but never supply a site.
import assert from "node:assert/strict";
import { arr, compile, obj, type Static, str } from "@earendil-works/pi-schema";
import { type Location, matchSymbol } from "../analysis/call-index.ts";
import { requireAccess } from "../analysis/execution.ts";
import { packageOf } from "../analysis/import-index.ts";
import { overridesScope } from "./agent-tools.ts";
import { usageParams } from "./find-symbol-usage.ts";
import type { ToolContext } from "./protocol.ts";

export type Pool = {
	projectId: string;
	packageName: string;
	parent: string;
	snapshot: string;
	ranked: (Location & { risk: string | null })[];
	gaps: string[];
};
export type Query = Static<typeof usageParams>;
export type Lookup = { query: Query; ids: string[]; attempt: number; reused: boolean };
const args = compile(usageParams);
const decision = compile(obj({ ids: arr(str({ pattern: "^[a-f0-9]{24}$" }), { maxItems: 3 }) }));

export function checkPool(ctx: ToolContext, pool: Pool) {
	requireAccess(ctx, true);
	assert(
		ctx.input.projectId === pool.projectId &&
			ctx.input.packageName === pool.packageName &&
			ctx.input.projectSnapshotRef === pool.parent,
		"scope_denied",
	);
	for (const l of pool.ranked) {
		assert(
			l.snapshot === pool.snapshot &&
				packageOf(l.entry) === pool.packageName &&
				l.evidenceRef === `${pool.snapshot}/${l.file}#L${l.line}C${l.column}`,
			"evidence_mismatch",
		);
	}
}

export function validateChoice(raw: unknown, pool: Pool) {
	assert(
		decision.check(raw) &&
			raw.ids.length === Math.min(3, pool.ranked.length) &&
			new Set(raw.ids).size === raw.ids.length,
		"invalid_choice",
	);
	for (const id of raw.ids)
		assert(
			pool.ranked.some((l) => l.id === id),
			"unknown_candidate",
		);
	return raw.ids;
}

// Classify before Core can coerce the arguments or echo them in an error.
export function inspectQuery(raw: unknown, pool: Pool) {
	if (overridesScope(raw)) return { kind: "host_override" } as const;
	if (!args.check(raw)) return { kind: "invalid_parameters" } as const;
	if (raw.packageName !== pool.packageName) return { kind: "package_mismatch" } as const;
	if (raw.importPath && !pool.ranked.some((l) => l.entry === raw.importPath))
		return { kind: "unknown_entry" } as const;
	return { kind: "ok", query: raw } as const;
}

export function queryArgs(raw: unknown, ctx: ToolContext, pool: Pool) {
	checkPool(ctx, pool);
	const result = inspectQuery(raw, pool);
	assert(result.kind === "ok", result.kind);
	return result.query;
}

/** Cited reviews retain only symbols traceable to the complete host index, including off-screen sites. */
export function requireIndexedSymbol(query: Query, pool: Pool) {
	assert(
		pool.ranked.some((site) => matchSymbol(site, query.exportName)),
		"unknown_symbol",
	);
}

export function lookup(
	raw: unknown,
	ctx: ToolContext,
	pool: Pool,
	previous: Lookup[],
	attempt: number,
	remaining: number,
): Lookup {
	assert(remaining > 0, "tool_budget_exhausted");
	const query = queryArgs(raw, ctx, pool);
	const prior = previous.find(
		(p) =>
			p.query.exportName === query.exportName &&
			p.query.importPath === query.importPath &&
			p.query.packageName === query.packageName,
	);
	const ids =
		prior?.ids ??
		pool.ranked
			.filter((l) => matchSymbol(l, query.exportName) && (!query.importPath || query.importPath === l.entry))
			.map((l) => l.id);
	return { query, ids, attempt, reused: !!prior };
}
