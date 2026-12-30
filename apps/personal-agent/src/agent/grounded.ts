// Validate proposed changes against source spans. Only explicit, unambiguous export bindings can authorize a path.
import { compile } from "@earendil-works/pi-schema";
import { packageOf } from "../analysis/import-index.ts";
import type { Change } from "../extraction.ts";
import { usageParams } from "../tools/find-symbol-usage.ts";
import { scopeOf } from "./release-facts.ts";
import type { Candidate } from "./verification.ts";

type Proposal = Candidate["changes"][number];
type Span = ReturnType<typeof scopeOf>["clauses"][number];
const lookup = compile(usageParams);
const marker = /^(?:[-*+]|\d+\.)\s+/;
const blocked =
	/\b(?:suppose|imagine|hypothetical|examples?|documentation|roadmap|unreleased|planned|plans?|planning|proposed|future|upcoming|next release|would|will|might|withdrawn|cancelled|unchanged|instead of|except|unless|only for tests?)\b/i;
const deletion =
	/\b(?:remove[ds]?|drop(?:ped|s)?|eliminat(?:ed|es?)|discontinued|withdrew|no longer|stopped|ceased)\b/i;
const deprecated = /\bdeprecat(?:e[ds]?|ion)\b/i;
const field =
	/\b(?:parameters?|options?|props?|propert(?:y|ies)|attributes?|arguments?|methods?|flags?|fields?|keys?|overloads?|types?|support|examples?|tests?|docs?|dependencies|dependency)\b/i;

/** Extend source coverage only for unique, complete citations, preserving all unrelated prior obligations. */
export function groundProposals(
	body: string,
	packageName: string,
	version: string,
	proposals: Proposal[],
	facts: Change[],
	sentences: Map<Change, string>,
	policy: "clauses-6" | "clauses-7",
) {
	if (!proposals.length || /<!--|<(?:pre|code|script|style)\b/i.test(body)) return false;
	const lines = body.split(/\r\n?|\n/);
	const scope = scopeOf(lines, packageName, "grounded");
	for (const p of proposals) {
		if (!body.includes(p.evidenceSnippet)) continue;
		const quote = p.evidenceSnippet.trim().replace(marker, "");
		const matches = scope.clauses.filter((s) => s.text === quote || s.quote === quote || s.text === `${quote}.`);
		const first = matches[0];
		if (!first || matches.some((s) => s.line !== first.line)) continue;
		const line = first.line;
		const sameLine = facts.filter((f) => f.sourceLocation.line === line);
		// Already located changes (including export lists) retain the original checks and one-to-one identity.
		if (
			sameLine.some(
				(c) => c.evidenceSnippet === quote || c.evidenceSnippet === `${quote}.` || sentences.get(c) === quote,
			)
		)
			continue;
		const possible: { span: Span; change: Change }[] = [];
		for (const span of matches) {
			if (span.text.length > 1200 || scope.excluded.get(line)?.has(span.column) || scope.duplicates.has(span.text))
				continue;
			// The extra evidence path is available only for an entire, unambiguous physical line.
			// It cannot return path_verified, even when a model or the project suggests an entry.
			let change = anchor(p, span, packageName, version);
			if (
				!change &&
				policy === "clauses-7" &&
				!sameLine.length &&
				span.text === span.quote &&
				p.evidenceSnippet === lines[line - 1]
			)
				change = upstreamNotice(p, span, packageName, lines);
			if (change && !scope.conflicted(change)) possible.push({ span, change });
		}
		if (possible.length !== 1) continue;
		const [{ span, change }] = possible;
		if (sameLine.some((c) => c.evidenceSnippet === span.text || sentences.get(c) === span.text)) continue;
		// A full line can be recovered from a sentence, but a partial word or truncated sentence is never rescued.
		if (!sameLine.length && span.quote !== span.text && span.quote.length <= 1200) {
			change.evidenceSnippet = span.quote;
			change.sourceLocation.column = lines[line - 1].indexOf(span.quote) + 1;
			sentences.set(change, span.text);
		}
		const header = scope.headers.get(line);
		const placeholder = facts.findIndex(
			(c) => c.sourceLocation.line === header && c.changeType === "breaking" && c.evidenceLevel === "insufficient",
		);
		if (placeholder >= 0) facts.splice(placeholder, 1);
		facts.push(change);
	}
	// A second, unaccounted-for export may invalidate a negative impact conclusion.
	// It can require review even though the host cannot extract it on its own.
	const covered = new Set(facts.map((c) => sentences.get(c) ?? c.evidenceSnippet));
	return scope.clauses.some(
		({ text, line, column }) =>
			!covered.has(text) &&
			!scope.excluded.get(line)?.has(column) &&
			/`[a-z_$][\w$]*`/i.test(text) &&
			(deletion.test(text) || deprecated.test(text)) &&
			!/\b(?:not|never|still|kept|unchanged)\b/i.test(text) &&
			!blocked.test(text),
	);
}

// These notices describe upstream compatibility only. They are not an export-to-entry binding.
type Notice = Exclude<Change, { evidenceLevel: "path_verified" }>;
const referenceLink =
	/\[(?:#\d+|@[\w-]+|[0-9a-f]{6,40}|(?:change|pr|issue|commit)(?: #?\d+)?)\]\(https?:\/\/[^\s()]+\)/gi;
const reversal =
	/\b(?:revert(?:ed|s)?|withdrawn|cancell?ed|rolled back|unchanged|not (?:true|changed|deprecated|required)|never|mistakenly|incorrectly)\b/i;

export function upstreamNotice(p: Proposal, span: Span, packageName: string, lines: string[]): Notice | undefined {
	const { line, column, text } = span;
	const { releaseId, changeType, exportName } = p;
	if (p.importPath !== null) return;
	// An adjacent correction can refer to the previous statement without repeating its subject.
	let next = line;
	while (next < lines.length && !lines[next].trim()) next++;
	const continuation = lines[next]?.trim();
	if (continuation && !continuation.startsWith("#")) {
		const statement = continuation.replace(marker, "");
		if (/^(?:correction|erratum)\b/i.test(statement)) return;
		if (reversal.test(statement) && (statement === continuation || /^(?:this|that|it|the above)\b/i.test(statement)))
			return;
	}
	// Remove only attribution and issue references. Link destinations, commit names and authors are not claims.
	const visible = text
		.replace(referenceLink, " ")
		.replace(/\(\s*(?:,\s*)*\)/g, " ")
		.trim()
		.replace(/(?:\s+#\d+|,?\s+(?:closes|fixes|refs?)(?:\s+#\d+)?)?\.?$/i, "")
		.trim();
	if (
		blocked.test(visible) ||
		reversal.test(visible) ||
		/\b(?:not|may|could|should|if|preview|sample|tests?|docs?|readme|proposal|typo|performance|benchmark|only|please|you|your)\b|n['’]t\b|[?!<]|>(?!=)/i.test(
			visible,
		)
	)
		return;
	const origin = { releaseId, sourceLocation: { line, column }, evidenceSnippet: text };
	if (changeType === "breaking") {
		// A version sync, CI upgrade, or added support for a runtime is not a newly declared lower bound.
		if (exportName !== null || !manifestFloor.test(visible)) return;
		if (
			lines.some(
				(row) =>
					/\b(?:node(?:\.js)?|engines?|runtime|requirement)\b/i.test(row) &&
					(reversal.test(row) || /\b(?:no longer|still supports?|not enforced|optional)\b/i.test(row)),
			)
		)
			return;
		return { ...origin, changeType, evidenceLevel: "insufficient", reason: "missing_export_name" };
	}
	if (!exportName || exportName === "default" || !lookup.check({ packageName, exportName })) return;
	if (lines.some((row) => row.includes(exportName) && reversal.test(row))) return;
	if (
		(changeType === "deprecation" && deprecatedSubject(visible, exportName)) ||
		(changeType === "behavior" && behaviorSubject(visible, exportName))
	)
		return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
}

const manifestFloor =
	/^(?:we )?(?:add(?:ed|s)?|declar(?:e[ds]?|ing)|set|specif(?:y|ied|ies))\s+(?:an? |the )?(?:engines?\s+)?`?node(?:\.js)?\s*>=\s*v?\d+(?:\.\d+){0,2}`?\s+(?:to|in)\s+`?package\.json`?$/i;

// A spelling error alone never establishes an action. Require a second, distinct identifier
// and an explicit replacement or backport relation before tolerating a missing or extra letter.
function deprecatedSubject(text: string, name: string) {
	const action =
		/^(?:we )?([a-z]+)\s+(?:the )?(?:(?:public|named|legacy|old) )?(?:(?:export|type|function) )?(['"`])([a-z_$][\w$]*)\2(.*)$/i.exec(
			text,
		);
	if (!action || action[3] !== name) return false;
	const verb = action[1].toLowerCase();
	const target =
		/^(?: and (?:backport(?:ed|s)?|introduc(?:e[ds]?))| in favou?r of) (?:the )?(['"`])([a-z_$][\w$]*)\1(?: type| function| export)?$/i.exec(
			action[4],
		);
	if (action[4] && (!target || target[2] === name)) return false;
	if (/^deprecate[ds]?$/.test(verb)) return true;
	const expected = "deprecate";
	if (!target || !verb.startsWith("dep") || Math.abs(verb.length - expected.length) !== 1) return false;
	const [longer, shorter] = verb.length > expected.length ? [verb, expected] : [expected, verb];
	let i = 0;
	while (i < shorter.length && longer[i] === shorter[i]) i++;
	// Only a repeated or missing letter, not a different verb such as "depreciate".
	return expected.includes(longer[i]) && longer.slice(i + 1) === shorter.slice(i);
}

// A Markdown subject is not enough. Require an observable operation and its input or update trigger.
function behaviorSubject(text: string, name: string) {
	const heading = /^\*\*([a-z_$][\w$]*)(?::\*\*|\*\*:)\s+(.+)$/i.exec(text);
	if (!heading || heading[1] !== name) return false;
	const detail = heading[2];
	const trigger =
		/\s+(?:with|when|on|after|as) (?:the )?(?:deps|dependencies|inputs?|arguments?|props?|values?)(?: (?:change[ds]?|updates?|are updated))?$/i.exec(
			detail,
		);
	if (!trigger) return false;
	const operation = detail.slice(0, trigger.index);
	const active =
		/^(?:refresh(?:es|ed)?|updat(?:e[ds]?|ing)|recomput(?:e[ds]?|ing)|recalculat(?:e[ds]?|ing)|resets?|re-?runs?) (.+)$/i.exec(
			operation,
		);
	const subject =
		active?.[1] ??
		/^(?:make |ensure )?(.+?) (?:to be|is|gets|is now) (?:refreshed|updated|recomputed|recalculated|reset|re-?run)$/i.exec(
			operation,
		)?.[1];
	return (
		!!subject &&
		/^(?:(?:the|a|an) )?(?:(?:cached|memoized|invoked|returned|current) )?(?:callback|function|handler|return value|value|result|cache|state|output)$/i.test(
			subject,
		)
	);
}

export function anchor(p: Proposal, span: Span, packageName: string, version: string): Change | undefined {
	const { text, line, column } = span;
	const { changeType, exportName, importPath, releaseId } = p;
	const origin = { releaseId, sourceLocation: { line, column }, evidenceSnippet: text };
	// Markdown URL targets and quoted literals cannot supply verbs, version assertions or polarity.
	const visible = text.replace(/\]\([^)]*\)|https?:\/\/\S+/g, " ");
	const prose = visible.replace(/`[^`]*`|"[^"]*"|(?<!\w)'[^']*'/g, (s) => " ".repeat(s.length));
	if (blocked.test(prose) || /^\s*>/.test(text) || /\?|\b(?:nobody|no one|without|neither|denied)\b/i.test(prose))
		return;
	if (changeType === "behavior" || changeType === "breaking") {
		if (!weakEvidence(changeType, prose)) return;
		if (exportName === null)
			return importPath === null
				? { ...origin, changeType, evidenceLevel: "insufficient", reason: "missing_export_name" }
				: undefined;
		if (changeType === "breaking" || field.test(prose) || !symbolAnchor(visible, exportName)) return;
		// A behavioral description never confirms an import path.
		return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	}
	if (changeType !== "removal" && changeType !== "deprecation") return;
	if (
		!exportName ||
		exportName === "default" ||
		!lookup.check({ packageName, exportName }) ||
		!symbolAnchor(visible, exportName)
	)
		return;
	if (
		field.test(prose) ||
		/\b(?:not|never|may|could|should|if|when|consider|proposal|revert\w*|restore\w*|still|please|your|you|instead|migrate|replace\w*|switch|rename\w*)\b|n['’]t\b/i.test(
			prose,
		)
	)
		return;
	if (!boundAction(prose, visible, exportName, changeType)) return;
	if (
		/\b(?:no longer|stopped|ceased)\b/i.test(prose) &&
		!/\b(?:exports?|exported|exporting|provides?|available|expos(?:es?|ed|ing)|shipped|ships?)\b/i.test(prose)
	)
		return;
	for (const m of prose.matchAll(/\b(?:(?:version|release|as of|since|in|with)\s+v?|v)(\d+(?:\.\d+){0,2})\b/gi)) {
		if (version !== m[1] && !version.startsWith(`${m[1]}.`)) return;
	}
	const tokens = Array.from(visible.matchAll(/(?<!\w)([`"'])([^`"'\n]+)\1/g));
	const others = tokens.filter((m) => m[2] !== exportName && m[2] !== `${exportName}()`);
	if (others.length === 0) {
		return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	}
	const path = others[0];
	if (
		others.length !== 1 ||
		!visible.includes(`\`${exportName}\``) ||
		!importPath ||
		path[2] !== importPath ||
		importPath === exportName ||
		packageOf(importPath) !== packageName ||
		!lookup.check({ packageName, exportName, importPath })
	)
		return;
	// For a postposed entry, check the entire symbol-to-path span. "Removed X calls from Y"
	// deletes uses of X and is not evidence of the removal of X itself.
	const before = visible.slice(0, path.index);
	const after = visible.slice(path.index + path[0].length);
	const symbolAt = visible.indexOf(`\`${exportName}\``);
	if (symbolAt < path.index) {
		const between = before
			.slice(symbolAt + exportName.length + 2)
			.trim()
			.toLowerCase()
			.split(/\s+/);
		if (between.some((w) => !bindingWords.has(w))) return;
	} else if (!/^(?:\s*(?:export|symbol|function))?\s*[.;]?$/.test(visible.slice(symbolAt + exportName.length + 2)))
		return;
	if (
		!/\b(?:from|by|in|module|package|entry point|exports? of)\s+(?:(?:the|root|main|entry|point|public|named|module|package|exports?|of|default)\s+)*$/i.test(
			before,
		) &&
		!(/^\s*$/.test(before) && /\b(?:exports?|exposes?|provides?)\b/i.test(after))
	)
		return;
	return {
		...origin,
		changeType,
		exportName,
		importPath,
		evidenceLevel: "path_verified",
		reason: "explicit_import_path",
	};
}

// Only inspect the short gap between the proposed identifier and an action in the same statement.
// Unrelated changes, instructions and secondary objects must not authorize an export lookup as a removal.
function boundAction(prose: string, visible: string, name: string, kind: "removal" | "deprecation") {
	if (
		/\b(?:and|but|while|or|rather|instructions?|readme|recommend\w*|import\w*|also added|kept|retained|except|to (?:remove|drop|deprecate))\b/i.test(
			prose,
		)
	)
		return false;
	if (kind === "deprecation" && deletion.test(prose)) return false;
	const verb = (kind === "removal" ? deletion : deprecated).exec(prose);
	if (!verb) return false;
	if (/\b(?:fix(?:ed|es)?|regression|bug|incorrectly|previously|mistakenly)\b/i.test(prose.slice(0, verb.index)))
		return false;
	const literal = visible.indexOf(`\`${name}\``);
	if (literal < 0)
		return (
			kind === "deprecation" &&
			visible
				.slice(verb.index + verb[0].length)
				.trim()
				.replace(/[.;]$/, "")
				.split(".")
				.at(-1) === name
		);
	const passive = literal < verb.index;
	const gap = passive
		? prose.slice(literal + name.length + 2, verb.index)
		: prose.slice(verb.index + verb[0].length, literal);
	const words = gap.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (passive)
		return words.some((w) => auxiliaries.has(w)) && words.every((w) => auxiliaries.has(w) || modifiers.has(w));
	if (
		words.length &&
		!["export", "function", "symbol", "api"].some((w) => words.includes(w)) &&
		words.some((w) => !modifiers.has(w))
	)
		return false;
	return !/[,:;]|\b(?:from|in|for|by|to|on|about|with|inside|using|which|that)\b/i.test(gap);
}

const auxiliaries = new Set(["was", "is", "been", "has", "had", "being", "were", "are"]);
const bindingWords = new Set([
	...auxiliaries,
	"from",
	"in",
	"by",
	"of",
	"the",
	"a",
	"public",
	"named",
	"root",
	"main",
	"entry",
	"point",
	"default",
	"module",
	"package",
	"export",
	"exports",
	"symbol",
	"function",
	"api",
	"no",
	"longer",
	"exported",
	"available",
	"exposed",
	"now",
	"removed",
	"dropped",
	"deprecated",
	"discontinued",
	"eliminated",
]);
const modifiers = new Set([
	"a",
	"an",
	"the",
	"named",
	"function",
	"symbol",
	"api",
	"export",
	"exports",
	"exposes",
	"exporting",
	"public",
	"old",
	"legacy",
	"previously",
	"deprecated",
	"finally",
	"now",
	"officially",
	"also",
]);

function symbolAnchor(visible: string, name: string) {
	// An exact code token or the named member of a namespace, never an unrelated substring or link target.
	const names = visible.match(/(?:[\w$]+\.)*[a-z_$][\w$]*/gi) ?? [];
	return (
		names.some((n) => n === name || n.endsWith(`.${name}`)) &&
		(visible.includes(`\`${name}\``) ||
			visible.includes(`\`${name}()\``) ||
			names.some((n) => n.endsWith(`.${name}`)))
	);
}

function weakEvidence(type: "behavior" | "breaking", prose: string) {
	if (
		/\b(?:docs?|typo|benchmark|performance|speed|readme|links?|not fixed|does not change|no changes?)\b/i.test(prose)
	)
		return false;
	if (type === "breaking")
		return (
			/\b(?:requires?|minimum|only|dropped|drops?|unsupported|incompatible|breaking|removed|no longer)\b/i.test(
				prose,
			) &&
			/\b(?:node|runtime|support|esm|commonjs|cjs|modules?|browsers?|versions?|engines?)\b/i.test(prose) &&
			!/\b(?:not|never|may|if|could)\b/i.test(prose)
		);
	return (
		/\b(?:fix(?:es|ed)?|correct(?:ly|ed|s)?|revert(?:s|ed)?|chang(?:e[ds]?|ing)|instead|defaults?|no longer|now|previously|returns?|throws?|rejects?|ignores?)\b/i.test(
			prose,
		) && !/\b(?:add(?:s|ed|ing)?|introduc(?:es?|ed)|new (?:option|feature)|now possible|newly|can now)\b/i.test(prose)
	);
}
