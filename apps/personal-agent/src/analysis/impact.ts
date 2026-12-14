// Query only symbols supplied by the upstream extractor. A missing path can never be inferred downstream.
import type { Change } from "../extraction.ts";
import type { ReleaseRange } from "../tools/fetch-release-range.ts";
import { createUsageSearch, type UsageResult } from "../tools/find-symbol-usage.ts";
import { AnalysisError, type Failure, type ToolContext } from "../tools/protocol.ts";
import { observeTool, type ToolTrace } from "../tools/trace.ts";
import type { NamedImport } from "./import-index.ts";

export type Usage = { complete: boolean; imports: NamedImport[]; queries: UsageResult[] };
type Impact =
	| { kind: "affected"; impactLevel: "high"; reason: "exact_match"; location: NamedImport; releaseId: number }
	| { kind: "not_found"; impactLevel: "none"; reason: "no_matching_import" }
	| {
			kind: "uncertain";
			impactLevel: "unknown";
			reason: string;
			evidenceLevel?: "insufficient" | "symbol_only";
			candidates?: NamedImport[];
	  };

export function toolError(failure: Failure) {
	const { kind, reason } = failure;
	if (kind === "not_found") return new AnalysisError("dependency_not_found", reason);
	if (kind !== "unavailable") return new AnalysisError(kind, reason);
	if (reason === "snapshot_missing" || reason === "timeout") return new AnalysisError(reason, reason);
	if (["network_error", "rate_limited", "http_error", "invalid_response", "snapshot_write_failed"].includes(reason))
		return new AnalysisError("unavailable", reason);
	return new AnalysisError("snapshot_invalid", reason);
}

export async function findUsage(
	ctx: ToolContext,
	changes: Change[],
	trace?: (event: ToolTrace) => void,
): Promise<Usage> {
	const search = createUsageSearch(ctx);
	const queries: UsageResult[] = [];
	const imports = new Map<string, NamedImport>();
	for (const change of changes) {
		if (change.evidenceLevel === "insufficient") continue;
		const { exportName } = change;
		const importPath = change.evidenceLevel === "path_verified" ? change.importPath : undefined;
		if (queries.some((q) => q.query.exportName === exportName && q.query.importPath === importPath)) continue;
		const query = { packageName: ctx.input.packageName, exportName, ...(importPath && { importPath }) };
		const result = await observeTool("find_symbol_usage", () => search.findSymbolUsage(query), trace);
		if (result.kind !== "ok") throw toolError(result);
		queries.push(result);
		for (const item of result.matches) imports.set(item.evidenceRef, item);
	}
	return {
		complete: queries.length > 0 && queries.every((q) => q.coverage.status === "complete"),
		imports: [...imports.values()],
		queries,
	};
}

export function assessImpact(
	changes: Change[],
	usage: Pick<Usage, "complete" | "imports">,
	range?: ReleaseRange,
): Impact {
	if (!changes.length)
		return {
			kind: "uncertain",
			impactLevel: "unknown",
			evidenceLevel: "insufficient",
			reason: range?.coverage.gaps.find((gap) => gap !== "unverified_collection") ?? "missing_change",
		};
	const unresolved = changes.find((change) => change.evidenceLevel !== "path_verified");
	if (unresolved?.evidenceLevel === "symbol_only") {
		const candidates = usage.imports.filter((item) => item.exportName === unresolved.exportName);
		return {
			kind: "uncertain",
			impactLevel: "unknown",
			evidenceLevel: "symbol_only",
			reason: unresolved.reason,
			candidates,
		};
	}
	if (unresolved)
		return { kind: "uncertain", impactLevel: "unknown", evidenceLevel: "insufficient", reason: unresolved.reason };
	if (range?.coverage.status === "incomplete")
		return {
			kind: "uncertain",
			impactLevel: "unknown",
			reason: range.coverage.gaps[0] ?? "incomplete_releases",
			candidates: usage.imports,
		};
	if (range?.releases.some((release) => !changes.some((c) => c.releaseId === release.releaseId)))
		return {
			kind: "uncertain",
			impactLevel: "unknown",
			evidenceLevel: "insufficient",
			reason: "unclassified_release",
		};
	if (!usage.complete) return { kind: "uncertain", impactLevel: "unknown", reason: "incomplete_scan" };
	for (const change of changes) {
		if (change.evidenceLevel !== "path_verified") continue;
		const location = usage.imports.find(
			(item) => item.exportName === change.exportName && item.importPath === change.importPath,
		);
		if (!location) continue;
		if (change.changeType !== "removal" && change.changeType !== "breaking")
			return { kind: "uncertain", impactLevel: "unknown", reason: "unsupported_change" };
		return { kind: "affected", impactLevel: "high", reason: "exact_match", location, releaseId: change.releaseId };
	}
	if (range?.coverage.versionHistory === "unverified")
		return { kind: "uncertain", impactLevel: "unknown", reason: "unverified_version_history" };
	return { kind: "not_found", impactLevel: "none", reason: "no_matching_import" };
}
