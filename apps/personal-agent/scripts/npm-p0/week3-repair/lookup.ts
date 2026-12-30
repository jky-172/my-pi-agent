// Only the original six frozen clients may ask for an in-memory call-index lookup.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { matchSymbol } from "../../../src/analysis/call-index.ts";
import { taskContext } from "../../../src/analysis/execution.ts";
import { inspectQuery, type Lookup, lookup, type Pool, requireIndexedSymbol } from "../../../src/tools/call-usage.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { checkAccess } from "../../../src/tools/protocol.ts";
import { hash } from "../projects.ts";
import { digest, dir, grants, ids as projects, taskFor } from "../week3/cases.ts";
import { view } from "../week3/protocol.ts";
import type { StaticCase } from "../week3/static.ts";

/** Resolve one-based B selectors against a sealed index, never against locations sent by the caller. */
export function queryCalls(item: StaticCase, ids: number[]): Lookup[] {
	assert(ids.length <= 3, "tool_budget_exhausted");
	const { info, pool } = authorizedIndex(item);
	if (!ids.length) return [];
	const input = {
		ownerId: "demo",
		projectId: info.caseId,
		projectSnapshotRef: info.sourceDigest,
		packageName: info.packageName,
		targetVersion: info.to,
		source: "github" as const,
	};
	const ctx = taskContext("unused", input, {
		authorize: (scope) => scope === input,
		allowRepository: (scope, repo) => scope === input && repo === info.upstream,
	});
	const attempt = info.caseId === "js-wacz" ? 1 : 2;
	const results: Lookup[] = [];
	for (const id of ids) {
		const site = pool.ranked[id - 1];
		assert(Number.isSafeInteger(id) && id > 0 && site?.kind === "call", "invalid_call_selector");
		const exportName = site.members[0] ?? site.exportName;
		assert(!results.some((r) => r.query.exportName === exportName), "duplicate_symbol");
		const query = { packageName: info.packageName, importPath: site.entry, exportName };
		requireIndexedSymbol(query, pool);
		if (info.packageName === "glob" || info.packageName === "semver") {
			results.push(lookup(query, ctx, pool, results, attempt, 3 - results.length));
			continue;
		}
		// lookup also requires a live release grant. This local operation can only filter the sealed uuid index.
		assert(
			info.caseId === "setup-node" &&
				info.repo === "actions/setup-node" &&
				info.packageName === "uuid" &&
				info.upstream === "uuidjs/uuid" &&
				!checkAccess(ctx, info.packageName, "find_symbol_usage"),
			"scope_denied",
		);
		const checked = inspectQuery(query, pool);
		assert(checked.kind === "ok", checked.kind);
		const matches = pool.ranked.filter((s) => s.entry === query.importPath && matchSymbol(s, exportName));
		results.push({ query, ids: matches.map((s) => s.id), attempt, reused: false });
	}
	return results;
}

// Pin the original seal independently of the supplied evidence. Read only the small static tables and
// the selected plan, avoiding a full TypeScript scan or a shared mutable cache between requests.
const staticSeal = "8aa3bc80d7994553fd108356906c636b84c31e928829fb94b5f7c39064c58b71";

function authorizedIndex(item: StaticCase) {
	const caseId = item.info.caseId;
	const index = projects.indexOf(caseId);
	assert(index >= 0, "scope_denied");
	const seal = safeRead(dir, "static-seal.json");
	assert.equal(hash(seal), staticSeal, "static_seal");
	const hashes: Record<string, string> = JSON.parse(seal);
	function rows(name: string) {
		const file = safeRead(dir, name);
		assert.equal(hash(file), hashes[name], "static_digest");
		return file.trimEnd().split("\n");
	}
	const info: StaticCase["info"] = JSON.parse(rows("inputs.jsonl")[index]);
	const details: StaticCase["details"] = JSON.parse(rows("static-evidence.jsonl")[index]);
	assert(info.caseId === caseId && details.caseId === caseId && isDeepStrictEqual(item.info, info), "scope_denied");
	assert(isDeepStrictEqual(item.task, taskFor(caseId, grants)), "source_mismatch");
	assert(isDeepStrictEqual(item.details, details), "pool_mismatch");
	const original: StaticCase["rows"] = rows("static.jsonl")
		.map((line) => JSON.parse(line))
		.filter((r) => r.caseId === caseId);
	assert(isDeepStrictEqual(item.rows, original), "selector_table_mismatch");
	for (const row of original)
		assert.equal(digest(view(row.group, item.evidence)), row.inputDigest, "evidence_mismatch");
	const pool: Pool = {
		projectId: caseId,
		packageName: info.packageName,
		snapshot: info.sourceDigest,
		parent: info.sourceDigest,
		ranked: details.ranked,
		gaps: details.gaps,
	};
	return { info, pool };
}
