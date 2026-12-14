// A search belongs to one host-authorized snapshot. Only a complete index build can enter the cache.
import { setImmediate } from "node:timers/promises";
import { arr, compile, int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-schema";
import { type ImportIndex, indexFile, namedImport, packageOf } from "../analysis/import-index.ts";
import { readProject } from "./project.ts";
import {
	checkAccess,
	digest,
	failureSchema,
	packageNameSchema,
	snapshotFailure,
	type ToolContext,
} from "./protocol.ts";

export const usageParams = obj({
	packageName: packageNameSchema,
	exportName: str({ pattern: "^[A-Za-z_$][A-Za-z0-9_$]*$", maxLength: 128 }),
	importPath: opt(
		str({ pattern: "^(?:@[a-z0-9_-]+/)?[a-z0-9][a-z0-9._-]*(?:/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$", maxLength: 512 }),
	),
});
const args = compile(usageParams);
const success = obj({
	kind: lit("ok"),
	query: usageParams,
	projectSnapshotRef: digest,
	collectedAt: str(),
	matches: arr(namedImport),
	coverage: obj({
		status: oneOf(["complete", "incomplete"]),
		filesScanned: int(),
		filesSkipped: int(),
		gaps: arr(str()),
	}),
});
export const usageOutput = union([success, failureSchema]);
export type UsageResult = Static<typeof success>;

export function createUsageSearch(context: ToolContext) {
	const ctx = { ...context, input: { ...context.input } };
	const stats = { reads: 0, parses: 0, buildMs: 0, queryMs: 0 };
	let cached: ImportIndex | undefined;
	function stopped(start: number, signal?: AbortSignal) {
		if (signal?.aborted) return { kind: "cancelled", reason: "cancelled" } as const;
		const failure = checkAccess(ctx, ctx.input.packageName, "find_symbol_usage");
		if (failure) return failure;
		if (performance.now() - start >= (ctx.timeoutMs ?? 10000))
			return { kind: "unavailable", reason: "timeout" } as const;
	}
	async function getIndex(signal?: AbortSignal) {
		const { input } = ctx;
		const start = performance.now();
		const denied = stopped(start, signal);
		if (denied) return denied;
		if (cached) return { kind: "ok" as const, index: cached };
		try {
			stats.reads++;
			const project = readProject(ctx.directory, input);
			const index: ImportIndex = {
				imports: [],
				gaps: project.gaps.map((reason) => ({ reason })),
				filesScanned: 0,
				filesSkipped: project.filesSkipped,
				collectedAt: new Date().toISOString(),
			};
			if (!project.files.length) index.gaps.push({ reason: "no_typescript_sources" });
			for (const { file, source } of project.files) {
				// Yield at file boundaries so an in-flight abort or revocation can interrupt a large scan.
				await setImmediate();
				const failure = stopped(start, signal);
				if (failure) return failure;
				stats.parses++;
				try {
					indexFile(file, source, input.projectSnapshotRef, index);
				} catch (error) {
					if (!(error instanceof RangeError)) throw error;
					index.filesSkipped++;
					index.gaps.push({ reason: "parser_limit" });
				}
			}
			const failure = stopped(start, signal);
			if (failure) return failure;
			cached = index;
			return { kind: "ok" as const, index };
		} catch (error) {
			return snapshotFailure(error);
		} finally {
			stats.buildMs += performance.now() - start;
		}
	}

	async function findSymbolUsage(raw: unknown, signal?: AbortSignal): Promise<Static<typeof usageOutput>> {
		const started = performance.now();
		if (!args.check(raw)) return { kind: "invalid_input", reason: "invalid_parameters" };
		const { packageName, importPath, exportName } = raw;
		if (packageName !== ctx.input.packageName) return { kind: "scope_denied", reason: "project_access_denied" };
		if (importPath !== undefined && packageOf(importPath) !== packageName)
			return { kind: "invalid_input", reason: "package_path_mismatch" };
		const result = await getIndex(signal);
		if (result.kind !== "ok") return result;
		// Even a cache hit crosses an await. Check for a revocation before inspecting the index.
		const denied = stopped(started, signal);
		if (denied) return denied;
		const start = performance.now();
		const { imports, gaps, filesScanned, filesSkipped, collectedAt } = result.index;
		const relevant = new Set<string>();
		for (const gap of gaps) {
			if (gap.exportName && gap.exportName !== exportName) continue;
			if (
				!gap.importPath ||
				(importPath ? gap.importPath === importPath : packageOf(gap.importPath) === packageName)
			)
				relevant.add(gap.reason);
		}
		const matches = imports.filter(
			(item) =>
				item.packageName === packageName &&
				item.exportName === exportName &&
				(!importPath || item.importPath === importPath),
		);
		stats.queryMs += performance.now() - start;
		const failure = stopped(started, signal);
		if (failure) return failure;
		return {
			kind: "ok",
			query: raw,
			projectSnapshotRef: ctx.input.projectSnapshotRef,
			matches,
			collectedAt,
			coverage: {
				status: relevant.size ? "incomplete" : "complete",
				filesScanned,
				filesSkipped,
				gaps: [...relevant],
			},
		};
	}
	return { findSymbolUsage, getIndex, stats };
}
