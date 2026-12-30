// A model proposes citations. Only independently located release clauses and scoped tool facts can enter the report.
import { arr, compile, int, nullable, obj, oneOf, type Static, str } from "@earendil-works/pi-schema";
import semver from "semver";
import type { Usage } from "../analysis/impact.ts";
import type { NamedImport } from "../analysis/import-index.ts";
import { type Change, type ExtractorVersion, extractChanges } from "../extraction.ts";
import type { Release } from "../releases.ts";
import type { UsageResult } from "../tools/find-symbol-usage.ts";
import { stable } from "../tools/protocol.ts";
import { groundProposals } from "./grounded.ts";
import { naturalClauses } from "./natural-clauses.ts";
import { releaseFacts } from "./release-facts.ts";
import { refineRemovals } from "./removals.ts";
import { groundSemantic } from "./semantic.ts";

const position = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const ref = str({ pattern: "^r[1-9][0-9]{0,4}$" });
const symbol = str({ pattern: "^[A-Za-z_$][A-Za-z0-9_$]*$", maxLength: 128 });
const path = str({ minLength: 1, maxLength: 512 });
const types = ["removal", "breaking", "deprecation", "rename", "planned_removal", "behavior", "other"] as const;
export const changeFields = {
	evidenceRef: ref,
	changeType: oneOf(types),
	exportName: nullable(symbol),
	importPath: nullable(path),
};
const proposed = obj({
	releaseId: position,
	...changeFields,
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
export type VerificationVersion =
	| "clauses-1"
	| "clauses-2"
	| "clauses-3"
	| "clauses-4"
	| "clauses-5"
	| "clauses-6"
	| "clauses-7"
	| "clauses-8"
	| "clauses-9"
	| "clauses-10"
	| "clauses-11"
	| "clauses-12"
	| "clauses-13";
export type ClaimDecision =
	| {
			kind: "accepted";
			evidenceLevel: Change["evidenceLevel"];
			reason: Change["reason"];
			basis?: string;
			qualification?: Extract<Change, { evidenceLevel: "insufficient" }>["qualification"];
	  }
	| { kind: "rejected"; reason: string; subjects?: string[] };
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

/** Determine lookup obligations from the original text, without using model proposals or downstream imports. */
export function evidenceClauses(
	body: string,
	releaseId: number,
	packageName: string,
	settings?: { verifier: "clauses-4" | "clauses-5"; version: string },
) {
	return locateClauses(
		body,
		releaseId,
		packageName,
		undefined,
		settings?.verifier ?? "clauses-4",
		settings?.version ?? "",
	);
}

function locateClauses(
	body: string,
	releaseId: number,
	packageName: string,
	extractorVersion: ExtractorVersion | undefined,
	version: VerificationVersion,
	releaseVersion: string,
	sentences?: Map<Change, string>,
) {
	let clauses = extractChanges({ releaseId, rawBody: body }, packageName, extractorVersion);
	appendWeakClauses(body, releaseId, clauses, version);
	if (version !== "clauses-1" && version !== "clauses-2" && /\bremoved?\b/i.test(body))
		clauses = refineRemovals(body, releaseId, packageName, clauses);
	if (version !== "clauses-4" && version !== "clauses-5") return clauses;
	const prior = naturalClauses(body, releaseId, packageName, clauses, sentences);
	return version === "clauses-5"
		? releaseFacts(body, releaseId, packageName, releaseVersion, prior, sentences)
		: prior;
}

export function verifyCandidate(
	candidate: Candidate,
	context: VerificationContext,
	version: VerificationVersion = "clauses-3",
	decisions?: ClaimDecision[],
) {
	const { changes, issues, independentSymbols, coverage } = verifyUpstream(candidate, context, version, decisions);
	// Project matches can provide candidate locations, never raise the evidence level of a release fact.
	const usage = verifyUsage(candidate, changes, context, issues);
	return { changes, issues, usage, independentSymbols, coverage };
}

type ReleaseEvidence = Omit<VerificationContext, "queries">;

function verifyUpstream(
	candidate: Pick<Candidate, "reviewed" | "changes">,
	context: ReleaseEvidence,
	version: VerificationVersion,
	decisions?: ClaimDecision[],
) {
	const issues: string[] = [];
	const reviewed = new Set(candidate.reviewed);
	const coverage = reviewCoverage(
		candidate.reviewed,
		context.releases.map((r) => r.ref),
	);
	if (coverage.duplicate.length) issues.push("duplicate_review");
	const changes: Change[] = [];
	const binding = version === "clauses-12" || version === "clauses-13";
	const effects = version === "clauses-11" || binding;
	const semantic = version === "clauses-8" || version === "clauses-9" || version === "clauses-10" || effects;
	const grounded = version === "clauses-6" || version === "clauses-7" || semantic;
	const sentences =
		version === "clauses-4" || version === "clauses-5" || grounded ? new Map<Change, string>() : undefined;
	const notes = new Map<string, { id: number; body: string; clauses: Change[]; uncovered: boolean }>();
	const bindings = new Map<Candidate["changes"][number], Change>();
	const diagnostics = decisions && semantic ? new Map<Candidate["changes"][number], string>() : undefined;
	const subjects = decisions && binding ? new Map<Candidate["changes"][number], string[]>() : undefined;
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
		const clauses = locateClauses(
			body,
			release.releaseId,
			context.packageName,
			context.extractorVersion,
			grounded ? "clauses-5" : version,
			item.version,
			sentences,
		);
		let uncovered = false;
		if (grounded && reviewed.has(ref) && sentences) {
			// Independent clauses still identify omissions. A missing grammar match no longer vetoes a grounded citation.
			const claims = candidate.changes.filter((c) => c.evidenceRef === ref && c.releaseId === release.releaseId);
			uncovered = semantic
				? groundSemantic(
						body,
						release.releaseId,
						context.packageName,
						item.version,
						claims,
						clauses,
						sentences,
						bindings,
						version,
						diagnostics,
						subjects,
					)
				: groundProposals(body, context.packageName, item.version, claims, clauses, sentences, version);
		}
		notes.set(ref, { id: release.releaseId, body, clauses, uncovered });
	}
	for (const ref of reviewed) if (!notes.has(ref)) issues.push("unknown_release_ref");

	const accepted = new Set<Change>();
	function reject(issue: string, reason = issue, names?: string[]) {
		issues.push(issue);
		decisions?.push({ kind: "rejected", reason, ...(names && { subjects: names }) });
	}
	for (const proposal of candidate.changes) {
		const note = notes.get(proposal.evidenceRef);
		if (!note || note.id !== proposal.releaseId || !reviewed.has(proposal.evidenceRef)) {
			reject("release_mismatch");
			continue;
		}
		const snippet = proposal.evidenceSnippet;
		if (!note.body.includes(snippet)) {
			reject("missing_snippet");
			continue;
		}
		// Match whole clauses classified in the original document. Re-parsing a selected substring
		// could erase a negation, a contradictory paragraph or a surrounding code fence.
		const quote = snippet.trim().replace(/^(?:[-*+]|\d+\.)\s+/, "");
		let change = semantic
			? bindings.get(proposal)
			: note.clauses.find(
					(c) => c.evidenceSnippet === quote || c.evidenceSnippet === `${quote}.` || sentences?.get(c) === quote,
				);
		if (!change) {
			reject("unverified_change", diagnostics?.get(proposal), subjects?.get(proposal));
			continue;
		}
		// A single export list gives each name its own evidence and coverage obligation.
		if (
			version !== "clauses-1" &&
			version !== "clauses-2" &&
			change.changeType === "removal" &&
			change.evidenceLevel === "path_verified" &&
			proposal.changeType === "removal" &&
			change.exportName !== proposal.exportName
		) {
			const citation = change.evidenceSnippet;
			change = note.clauses.find(
				(c) =>
					c.evidenceSnippet === citation &&
					c.changeType === "removal" &&
					c.evidenceLevel === "path_verified" &&
					c.exportName === proposal.exportName,
			);
			if (!change) {
				reject("export_mismatch");
				continue;
			}
		}
		if (accepted.has(change)) {
			reject("duplicate_change");
			continue;
		}
		if (
			version !== "clauses-5" &&
			!grounded &&
			change.evidenceLevel !== "insufficient" &&
			disputed(note.body, change.exportName)
		) {
			reject("ambiguous_scope");
			continue;
		}
		const mismatch = checkClaim(proposal, change);
		if (mismatch && mismatch !== "unsupported_import_path") {
			reject(mismatch);
			continue;
		}
		if (mismatch) issues.push(mismatch);
		accepted.add(change);
		changes.push(change);
		const basis = effects ? diagnostics?.get(proposal) : undefined;
		decisions?.push({
			kind: "accepted",
			evidenceLevel: change.evidenceLevel,
			reason: change.reason,
			...(basis && { basis }),
			...(change.evidenceLevel === "insufficient" &&
				change.qualification && { qualification: change.qualification }),
		});
	}
	const omitted: string[] = [];
	for (const [ref, note] of notes) {
		if (note.uncovered || note.clauses.some((c) => !accepted.has(c))) {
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
	// A bad quote must not erase independently attested weak evidence. Keep it out of the accepted LLM set.
	const independentSymbols =
		changes.length === 0
			? Array.from(notes.entries()).flatMap(([ref, note]) =>
					(version === "clauses-10" || effects) && !reviewed.has(ref)
						? []
						: note.clauses.filter(
								(c) =>
									c.evidenceLevel === "symbol_only" &&
									(version === "clauses-5" || grounded || !disputed(note.body, c.exportName)),
							),
				)
			: [];
	return { changes, issues, independentSymbols, coverage: { ...coverage, omitted, outcome } };
}

const planned = /^Removal is planned for (?:the )?next (?:major )?release\.?$/i;

// These narrow additional forms can establish a symbol or an ambiguous change, never a path.
function appendWeakClauses(body: string, releaseId: number, clauses: Change[], version: VerificationVersion) {
	if (/^[ \t]*(?:```|~~~)/m.test(body)) return;
	// Retain the original separator when a long subject and its object wrap across a line.
	const lines = body.split(/(?<=\n)|(?<=\r)(?!\n)/);
	if (version !== "clauses-1" && /\bnode\.js\b/i.test(body) && !/<!--|<(?:pre|code|script|style)\b/i.test(body))
		locateRuntimeRequirement(lines, releaseId, clauses);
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

// Only an explicit requirement in a Breaking list can replace its heading placeholder.
// Conflicting or repeated mentions are ambiguous. No runtime version can establish an export.
const runtimeRequirement =
	/^(?:now )?requires? node\.js (?:>= ?)?v?[1-9]\d{0,2}(?:\.\d{1,3}){0,2}(?: or (?:higher|later|newer))?\.?(?:[ \t]+[\da-f]{7,40})?$/i;
const excludedHeading =
	/\b(?:planned|upcoming|future|proposed|next|roadmap|docs?|documentation|examples?|tests?|(?:not |non[- ])breaking)\b/i;

function locateRuntimeRequirement(lines: string[], releaseId: number, clauses: Change[]) {
	let sectionLine: number | undefined;
	let excludedDepth: number | undefined;
	let requirement: Change | undefined;
	for (const [index, raw] of lines.entries()) {
		const line = raw.trimEnd();
		if (!line) continue;
		const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line);
		if (heading) {
			const depth = heading[1].length;
			if (excludedDepth && depth > excludedDepth) continue;
			excludedDepth = excludedHeading.test(heading[2]) ? depth : undefined;
			sectionLine = !excludedDepth && /^breaking(?: changes?)?:?$/i.test(heading[2]) ? index + 1 : undefined;
			continue;
		}
		const bullet = /^(?:[-*+]|\d+\.)[ \t]+/.exec(line);
		if (!bullet) sectionLine = undefined;
		if (!/\bnode\.js\b/i.test(line)) continue;
		if (requirement || !sectionLine || !bullet) return;
		const evidenceSnippet = line.slice(bullet[0].length);
		if (!runtimeRequirement.test(evidenceSnippet)) return;
		// An adjoining continuation may qualify or negate the apparent requirement.
		const next = lines[index + 1]?.trimEnd();
		if (next && !/^(?:#{1,6}|[-*+]|\d+\.)[ \t]+/.test(next)) return;
		requirement = {
			releaseId,
			evidenceSnippet,
			sourceLocation: { sectionLine, line: index + 1, column: bullet[0].length + 1 },
			changeType: "breaking",
			evidenceLevel: "insufficient",
			reason: "missing_export_name",
		};
	}
	if (!requirement) return;
	const headingLine = requirement.sourceLocation.sectionLine;
	const placeholder = clauses.findIndex((c) => c.changeType === "breaking" && c.sourceLocation.line === headingLine);
	if (placeholder < 0) clauses.push(requirement);
	else clauses[placeholder] = requirement;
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

function checkSource(item: VerificationContext["releases"][number], ctx: ReleaseEvidence) {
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
