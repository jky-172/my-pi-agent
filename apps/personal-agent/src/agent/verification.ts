// A model proposes citations. Only independently located release clauses and scoped tool facts can enter the report.
import { arr, compile, int, nullable, obj, oneOf, type Static, str } from "@earendil-works/pi-schema";
import semver from "semver";
import type { Usage } from "../analysis/impact.ts";
import type { NamedImport } from "../analysis/import-index.ts";
import { type Change, type ExtractorVersion, extractChanges } from "../extraction.ts";
import type { Release } from "../releases.ts";
import type { UsageResult } from "../tools/find-symbol-usage.ts";
import { stable } from "../tools/protocol.ts";

const position = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const ref = str({ pattern: "^r[1-9][0-9]{0,4}$" });
const symbol = str({ pattern: "^[A-Za-z_$][A-Za-z0-9_$]*$", maxLength: 128 });
const path = str({ minLength: 1, maxLength: 512 });
const types = ["removal", "breaking", "deprecation", "rename", "planned_removal", "behavior", "other"] as const;
const proposed = obj({
	releaseId: position,
	evidenceRef: ref,
	changeType: oneOf(types),
	exportName: nullable(symbol),
	importPath: nullable(path),
	evidenceSnippet: str({ pattern: "\\S", maxLength: 1200 }),
});
const location = obj({
	file: path,
	line: position,
	column: position,
	exportName: symbol,
	importPath: path,
	localName: str({ minLength: 1, maxLength: 128 }),
});
export const candidateSchema = obj({
	reviewed: arr(ref, { maxItems: 1000 }),
	changes: arr(proposed, { maxItems: 64 }),
	locations: arr(location, { maxItems: 64 }),
});
const validator = compile(candidateSchema);
// Keep all historical tool pairs intact. Only the final, structured response has no fresh tool declarations.
export function requireCandidate(payload: unknown) {
	if (!payload || typeof payload !== "object") throw new Error("invalid_chat_payload");
	const { tools: _tools, tool_choice: _choice, ...rest } = payload as Record<string, unknown>;
	return {
		...rest,
		response_format: {
			type: "json_schema",
			json_schema: { name: "release_candidate", strict: true, schema: candidateSchema },
		},
	};
}
export type Candidate = Static<typeof candidateSchema>;
export type VerificationContext = {
	extractorVersion?: ExtractorVersion;
	packageName: string;
	installedVersion: string;
	targetVersion: string;
	repository: string;
	// The stage 1.2 Release type fixes its repository to the sampling cohort.
	releases: {
		ref: string;
		version: string;
		snapshotRef: string;
		release: Omit<Release, "repository"> & { repository: string };
	}[];
	queries: UsageResult[];
};

const fields = [
	"reviewed 列全本任务已读的发布引用。无相关变更时 changes 留空。每个变更必须包含以下字段。",
	"releaseId 为发布数字 ID，evidenceRef 为对应的 r1 等短引用，evidenceSnippet 逐字引用完整变更句，保留反引号。",
	`changeType 取 ${types.join(" / ")} 之一。exportName 写上游原名，importPath 写完整入口，原文无法确认的字段必须填 null。`,
	"locations 只列工具命中且与变更相关的位置，逐项包含 file、line、column、exportName、importPath、localName，无位置填空数组。",
].join("\n");

export const legacyFormat = `只输出一个 JSON 对象，不加 Markdown。字段为 {"reviewed":["r1"],"changes":[],"locations":[]}。\n${fields}`;
export const candidateFormat = [
	"只输出一个紧凑 JSON 对象，顶层仅含 reviewed、changes、locations 三个数组，不加解释或 Markdown。",
	"从头到尾逐条审阅 releases。每条都检查行为变化和具体修复，同一发布可以有多项。选项名和实例方法不能当作导出。",
	"reviewed 每个已读 ref 只写一次，包括没有变更的发布。未读或原文截断的不要填。提交前逐条核对遗漏。",
	fields,
].join("\n");

export function reviewChecklist(releases: readonly { ref: string }[]) {
	return `本次待审阅的 ${releases.length} 条发布为 ${releases.map((r) => r.ref).join("、")}。`;
}

// Keep declarations distinct from the host's evidence. A valid empty array proves no coverage on its own.
export function reviewCoverage(declared: string[], refs: string[]) {
	const seen = new Set(declared);
	const missing = refs.filter((r) => !seen.has(r));
	const unknown = [...seen].filter((r) => !refs.includes(r));
	const duplicate = declared.filter((r, i) => declared.indexOf(r) !== i);
	return {
		reviewed: [...seen].filter((r) => refs.includes(r)),
		missing,
		unknown,
		duplicate,
		complete: !missing.length && !unknown.length && !duplicate.length,
	};
}

export type CandidateCoverage = ReturnType<typeof reviewCoverage> & {
	omitted: string[];
	outcome: "uncovered" | "omitted" | "empty" | "candidates" | "unverified";
};

export function parseCandidate(text: string): { kind: "ok"; value: Candidate } | { kind: "invalid"; reason: string } {
	if (Buffer.byteLength(text) > 32768) return { kind: "invalid", reason: "output_too_long" };
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { kind: "invalid", reason: "invalid_json" };
	}
	if (!validator.check(value)) return { kind: "invalid", reason: "invalid_schema" };
	return { kind: "ok", value };
}

export function verifyCandidate(candidate: Candidate, context: VerificationContext) {
	const issues: string[] = [];
	const reviewed = new Set(candidate.reviewed);
	const coverage = reviewCoverage(
		candidate.reviewed,
		context.releases.map((r) => r.ref),
	);
	if (coverage.duplicate.length) issues.push("duplicate_review");
	const changes: Change[] = [];
	const notes = new Map<string, { id: number; body: string; clauses: Change[] }>();
	const ids = new Set<number>();
	const snapshots = new Set<string>();
	for (const item of context.releases) {
		const { ref, snapshotRef, release } = item;
		if (!reviewed.has(ref)) issues.push("missing_release_review");
		if (notes.has(ref) || ids.has(release.releaseId) || snapshots.has(snapshotRef)) {
			issues.push("duplicate_release");
			continue;
		}
		const error = checkSource(item, context);
		if (error) {
			issues.push(error);
			continue;
		}
		ids.add(release.releaseId);
		snapshots.add(snapshotRef);
		const body = release.rawBody ?? "";
		const clauses = extractChanges(release, context.packageName, context.extractorVersion);
		appendWeakClauses(body, release.releaseId, clauses);
		notes.set(ref, { id: release.releaseId, body, clauses });
	}
	for (const ref of reviewed) if (!notes.has(ref)) issues.push("unknown_release_ref");

	const accepted = new Set<Change>();
	for (const proposal of candidate.changes) {
		const note = notes.get(proposal.evidenceRef);
		if (!note || note.id !== proposal.releaseId || !reviewed.has(proposal.evidenceRef)) {
			issues.push("release_mismatch");
			continue;
		}
		const snippet = proposal.evidenceSnippet;
		if (!note.body.includes(snippet)) {
			issues.push("missing_snippet");
			continue;
		}
		// Match whole clauses classified in the original document. Re-parsing a selected substring
		// could erase a negation, a contradictory paragraph or a surrounding code fence.
		const quote = snippet.trim().replace(/^(?:[-*+]|\d+\.)\s+/, "");
		const change = note.clauses.find((c) => c.evidenceSnippet === quote || c.evidenceSnippet === `${quote}.`);
		if (!change) {
			issues.push("unverified_change");
			continue;
		}
		if (accepted.has(change)) {
			issues.push("duplicate_change");
			continue;
		}
		if (change.evidenceLevel !== "insufficient" && disputed(note.body, change.exportName)) {
			issues.push("ambiguous_scope");
			continue;
		}
		const mismatch = checkClaim(proposal, change);
		if (mismatch) {
			issues.push(mismatch);
			if (mismatch !== "unsupported_import_path") continue;
		}
		accepted.add(change);
		changes.push(change);
	}
	const omitted: string[] = [];
	for (const [ref, note] of notes) {
		if (note.clauses.some((c) => !accepted.has(c))) {
			issues.push("omitted_change");
			omitted.push(ref);
		}
	}
	const outcome: CandidateCoverage["outcome"] = !coverage.complete
		? "uncovered"
		: omitted.length
			? "omitted"
			: issues.length
				? "unverified"
				: changes.length
					? "candidates"
					: "empty";
	const usage = verifyUsage(candidate, changes, context, issues);
	// A bad quote must not erase independently attested weak evidence. Keep it out of the accepted LLM set.
	const independentSymbols =
		changes.length === 0
			? Array.from(notes.values()).flatMap((note) =>
					note.clauses.filter((c) => c.evidenceLevel === "symbol_only" && !disputed(note.body, c.exportName)),
				)
			: [];
	return { changes, issues, usage, independentSymbols, coverage: { ...coverage, omitted, outcome } };
}

const planned = /^Removal is planned for (?:the )?next (?:major )?release\.?$/i;

// These narrow additional forms can establish a symbol or an ambiguous change, never a path.
function appendWeakClauses(body: string, releaseId: number, clauses: Change[]) {
	if (/^[ \t]*(?:```|~~~)/m.test(body)) return;
	// Retain the original separator when a long subject and its object wrap across a line.
	const lines = body.split(/(?<=\n)|(?<=\r)(?!\n)/);
	for (const [index, line] of lines.entries()) {
		if (/^(?: {4}|\t)/.test(line)) continue;
		const start = line.replace(/^[ \t]*(?:[-*+][ \t]+)?/, "");
		const evidenceSnippet = (
			/no longer exposes[ \t]*[\r\n]+$/i.test(start) ? start + (lines[index + 1] ?? "") : start
		).trimEnd();
		const removed =
			/^(?:[\w-]+ ){1,5}entry point no longer exposes\s+(?:the )?`([a-z_$][\w$]*)`(?: function)?\.?$/i.exec(
				evidenceSnippet,
			);
		const deprecated = /^This release deprecates (?:the )?(?:old )?([a-z_$][\w$]*) API\.?$/i.exec(evidenceSnippet);
		const exportName = removed?.[1] ?? deprecated?.[1];
		if (!exportName && !planned.test(evidenceSnippet)) continue;
		const sourceLocation = { line: index + 1, column: line.length - start.length + 1 };
		const origin = { releaseId, sourceLocation, evidenceSnippet };
		if (exportName) {
			clauses.push({
				...origin,
				changeType: removed ? "removal" : "deprecation",
				exportName,
				evidenceLevel: "symbol_only",
				reason: "missing_import_path",
			});
		} else {
			clauses.push({ ...origin, changeType: "other", evidenceLevel: "insufficient", reason: "missing_change" });
		}
	}
}

function disputed(body: string, name: string) {
	// Conservatively withhold a finding when even a past-tense bullet appears under a future heading.
	if (/^#{1,6}\s+.*\b(?:planned|upcoming|future|proposed|next major)\b/im.test(body)) return true;
	for (const denial of body.matchAll(
		/\b(?:did not|didn't|will not|never) (?:remove|rename|deprecate) `([a-z_$][\w$]*)`/gi,
	))
		if (denial[1] === name) return true;
	return false;
}

function checkSource(item: VerificationContext["releases"][number], ctx: VerificationContext) {
	const { version, release } = item;
	if (
		!stable.check(ctx.installedVersion) ||
		!stable.check(ctx.targetVersion) ||
		!stable.check(version) ||
		!semver.gt(version, ctx.installedVersion) ||
		!semver.lte(version, ctx.targetVersion)
	)
		return "release_out_of_range";
	const { tagName, repository, releaseUrl } = release;
	const host = repository.startsWith("synthetic/") ? "https://example.invalid" : "https://github.com";
	const base = `${host}/${repository}/releases/tag/`;
	if (
		repository !== ctx.repository ||
		![version, `v${version}`, `${ctx.packageName}@${version}`].includes(tagName) ||
		![tagName, encodeURIComponent(tagName), tagName.replaceAll("/", "%2F")].some((tag) => releaseUrl === base + tag)
	)
		return "release_source_mismatch";
}

function checkClaim(proposal: Candidate["changes"][number], change: Change) {
	const { changeType, exportName, importPath } = proposal;
	if (
		changeType !== change.changeType &&
		!(changeType === "behavior" && change.changeType === "other" && change.sourceLocation.sectionLine) &&
		!(changeType === "planned_removal" && planned.test(change.evidenceSnippet))
	)
		return "change_type_mismatch";
	if (change.evidenceLevel === "insufficient") {
		if (exportName !== null || importPath !== null) return "unverified_symbol";
	} else if (change.exportName !== exportName) return "export_mismatch";
	else if (change.evidenceLevel === "symbol_only") {
		if (importPath !== null) return "unsupported_import_path";
	} else if (change.importPath !== importPath) return "import_path_mismatch";
}

export function verifyUsage(
	candidate: Candidate,
	changes: Change[],
	ctx: VerificationContext,
	issues: string[],
): Usage {
	const queries = new Set<UsageResult>();
	const imports = new Map<string, NamedImport>();
	let complete = true;
	for (const change of changes) {
		if (change.evidenceLevel === "insufficient") continue;
		const path = change.evidenceLevel === "path_verified" ? change.importPath : undefined;
		const matching = ctx.queries.filter(
			({ query }) => query.packageName === ctx.packageName && query.exportName === change.exportName,
		);
		// A complete package query covers a precise path after filtering, but a narrow lookup
		// can never cover the candidate set of a symbol-only change.
		const result =
			matching.find(({ query }) => query.importPath === path) ??
			matching.find(({ query }) => query.importPath === undefined);
		if (!result) {
			issues.push("missing_usage_query");
			complete = false;
			continue;
		}
		queries.add(result);
		if (result.coverage.status !== "complete") complete = false;
		for (const match of result.matches) {
			if (match.packageName !== ctx.packageName || match.exportName !== change.exportName) continue;
			if (!path || match.importPath === path) imports.set(match.evidenceRef, match);
		}
	}
	const verified = [...imports.values()];
	for (const claim of candidate.locations) {
		const found = verified.some(
			(fact) =>
				fact.file === claim.file &&
				fact.line === claim.line &&
				fact.column === claim.column &&
				fact.exportName === claim.exportName &&
				fact.importPath === claim.importPath &&
				fact.localName === claim.localName,
		);
		if (!found) issues.push("unverified_location");
	}
	return { complete: queries.size > 0 && complete, imports: verified, queries: [...queries] };
}
