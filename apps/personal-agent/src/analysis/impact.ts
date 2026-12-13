// Offline adapter for the fixtures' single-line named imports. Unsupported syntax cannot prove absence.
import type { Change } from "../extraction.ts";
import { type AnalysisInput, readProject } from "./snapshots.ts";

type NamedImport = {
	kind: "named";
	file: string;
	line: number;
	importPath: string;
	exportName: string;
	localName: string;
};

type Usage = { complete: boolean; imports: NamedImport[] };
type Impact =
	| { kind: "affected"; impactLevel: "high"; reason: "exact_match"; location: NamedImport; releaseId: number }
	| { kind: "not_found"; impactLevel: "none"; reason: "no_matching_import" }
	| { kind: "uncertain"; impactLevel: "unknown"; reason: string; candidates?: NamedImport[] };

const namedImport =
	/^\s*import\s*\{\s*([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*\}\s+from\s+(["'])([^"']+)\3;?\s*$/;

export function findUsage(directory: string, input: AnalysisInput, changes: Change[]): Usage {
	if (changes.every((change) => change.evidenceLevel === "insufficient")) return { complete: false, imports: [] };
	const { sourceFile: file, source, sourceType } = readProject(directory, input);
	const imports: NamedImport[] = [];
	// Real fixtures are excerpts. Only synthetic projects supply the complete source for this adapter.
	let complete = sourceType === "synthetic" && source.trim().length > 0;
	for (const [index, text] of source.split(/\r\n?|\n/).entries()) {
		const match = namedImport.exec(text);
		if (!match) {
			if (/\b(?:import|export|require)\b|\/\*|`/.test(text)) complete = false;
			continue;
		}
		const [, exportName, alias, , importPath] = match;
		if (importPath === input.packageName || importPath.startsWith(`${input.packageName}/`)) {
			imports.push({ kind: "named", file, line: index + 1, importPath, exportName, localName: alias ?? exportName });
		}
	}
	return { complete, imports };
}

export function assessImpact(changes: Change[], usage: Usage): Impact {
	const unresolved = changes.find((change) => change.evidenceLevel !== "path_verified");
	if (unresolved?.evidenceLevel === "symbol_only") {
		const candidates = usage.imports.filter((item) => item.exportName === unresolved.exportName);
		return { kind: "uncertain", impactLevel: "unknown", reason: unresolved.reason, candidates };
	}
	if (unresolved || !changes.length)
		return { kind: "uncertain", impactLevel: "unknown", reason: unresolved?.reason ?? "missing_change" };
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
	return { kind: "not_found", impactLevel: "none", reason: "no_matching_import" };
}
