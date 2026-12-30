// Bind release actions to their own arguments before checking a model's citation or any local import.
import { compile } from "@earendil-works/pi-schema";
import { packageOf } from "../analysis/import-index.ts";
import type { Change } from "../extraction.ts";
import { usageParams } from "../tools/find-symbol-usage.ts";
import { blanketDenial, removalContext } from "./removals.ts";

type Origin = Pick<Change, "releaseId" | "sourceLocation" | "evidenceSnippet">;
type Clause = { text: string; line: number; column: number; quote: string };
type Action = { kind: "removal" | "deprecation"; subject: string; object: string; entry?: string };
type Dispute = { kind: Change["changeType"] | "any"; entry?: string };
const lookup = compile(usageParams);
const bullet = /^(?:[-*+]|\d+\.)[ \t]+/;
const qualifier =
	/^(?:but|except|unless|only|if|when|for|from|and|as|will|not|or|however|instead|provided|in (?:a |the )?(?:future|next|v\d+|tests?|examples?|docs?))\b/i;
const illustration =
	/^(?:imagine|suppose|if|examples?|for example|hypothetically|(?:in )?(?:a |the )?(?:future|next|proposed|planned|unreleased) (?:release|version)|(?:this|the following) (?:is|was|are|were) (?:an? )?(?:example|proposal|simulation))\b/i;
const withdrawal =
	/^(?:(?:actually|however)[, ]+)?(?:this|that|these|it|the above|the (?:change|removal))\b.{0,40}\b(?:reverted|cancelled|withdrawn|not (?:true|removed)|still (?:available|exported)|only (?:in|for|applies)|applies only|an example)\b/i;

/** Reconstruct complete facts from this release alone. Keep prior rules for distinct, non-overlapping evidence. */
export function releaseFacts(
	body: string,
	releaseId: number,
	packageName: string,
	version: string,
	prior: Change[],
	sentences?: Map<Change, string>,
): Change[] {
	if (/<!--|<(?:pre|code|script|style)\b/i.test(body)) return [];
	const lines = body.split(/\r\n?|\n/);
	const { clauses, headers, conflicted, excluded, duplicates } = scopeOf(lines, packageName);
	const retained = new Map<number, Change[]>();
	for (const c of prior) {
		const line = c.sourceLocation.line;
		// Re-establish single removals from the action and its own object. Multi-export lists
		// and the legacy wrapped entry-point form are already checked by the source parser.
		if (
			c.changeType === "removal" &&
			!/^removed? exports? from .+: | and make `|entry point no longer exposes\s/i.test(c.evidenceSnippet)
		)
			continue;
		if (conflicted(c) || excluded.get(line)?.has(c.sourceLocation.column) || duplicates.has(c.evidenceSnippet))
			continue;
		const row = retained.get(line) ?? [];
		row.push(c);
		retained.set(line, row);
	}

	const additions = new Map<number, { clause: Clause; fact: Change }[]>();
	for (const clause of clauses) {
		const { text, line, column } = clause;
		if (text.length > 1200 || excluded.get(line)?.has(column) || duplicates.has(text)) continue;
		const origin = { releaseId, sourceLocation: { line, column }, evidenceSnippet: text };
		const fact = classify(origin, packageName, version);
		if (!fact || conflicted(fact)) continue;
		const row = additions.get(line) ?? [];
		row.push({ clause, fact });
		additions.set(line, row);
		const header = headers.get(line);
		if (header) retained.delete(header);
	}

	for (const [line, row] of additions) {
		const other = (retained.get(line) ?? []).filter(
			(old) =>
				!row.some(
					({ clause, fact }) =>
						old.changeType === fact.changeType &&
						(old.evidenceSnippet === clause.text || old.evidenceSnippet === clause.quote),
				),
		);
		for (const { clause, fact } of row) {
			// Only one fact on this line: the full line and the unique sentence share an obligation.
			if (!other.length && row.length === 1 && clause.quote.length <= 1200 && clause.text !== clause.quote) {
				sentences?.set(fact, clause.text);
				fact.evidenceSnippet = clause.quote;
				fact.sourceLocation.column = lines[line - 1].indexOf(clause.quote) + 1;
			}
			other.push(fact);
		}
		retained.set(line, other);
	}
	return [...retained.values()]
		.flat()
		.sort(
			(a, b) => a.sourceLocation.line - b.sourceLocation.line || a.sourceLocation.column - b.sourceLocation.column,
		);
}

/** Keep document-level exclusions and retractions in force for both extraction and proposal checks. */
export function scopeOf(lines: string[], packageName: string, mode: "facts" | "grounded" = "facts") {
	const { blocked } = removalContext(lines);
	const clauses: Clause[] = [];
	const disputes = new Map<string, Dispute[]>();
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	const excluded = new Map<number, Set<number>>();
	// A physical continuation is recoverable only if it was the sole reason to withhold the anchor.
	const qualified = new Map<Clause, Clause>();
	function exclude(clause: Clause, continuation?: Clause) {
		const { line, column } = clause;
		const columns = excluded.get(line) ?? new Set<number>();
		if (continuation && !columns.has(column)) qualified.set(clause, continuation);
		else qualified.delete(clause);
		columns.add(column);
		excluded.set(line, columns);
	}
	const headers = new Map<number, number>();
	let heading: number | undefined;
	let priorClause: Clause | undefined;
	let lastAction: Clause | undefined;
	let denied = false;
	for (const [index, raw] of lines.entries()) {
		const line = index + 1;
		const quote = raw.trim().replace(bullet, "");
		if (!quote) continue;
		if (/^#{1,6}\s/.test(quote)) {
			heading = /^#{1,6}\s+breaking(?: changes?)?:?$/i.test(quote) ? line : undefined;
			priorClause = undefined;
			lastAction = undefined;
		}
		if (blocked.has(line)) continue;
		if (heading) headers.set(line, heading);
		let start = raw.indexOf(quote);
		for (const text of quote.split(/(?<=[.;])\s+/)) {
			const column = raw.indexOf(text, start) + 1;
			start = column - 1 + text.length;
			const clause = { text, line, column, quote };
			// A singular correction attaches to the last action. Only collective denials veto other items.
			if (blanketDenial.test(text) && !(lastAction && /^this (?:removal|change) was /i.test(text))) denied = true;
			if (seen.has(text)) duplicates.add(text);
			seen.add(text);
			// A continuation can limit the previous sentence. A rationale about a past bug cannot.
			if (priorClause) {
				if (illustration.test(priorClause.text)) exclude(clause);
				if (withdrawal.test(text)) exclude(priorClause);
				else if (qualifier.test(text) && (priorClause.line === line || !bullet.test(raw.trim())))
					exclude(priorClause, priorClause.line + 1 === line ? clause : undefined);
			}
			if (lastAction && withdrawal.test(text)) exclude(lastAction);
			if (text.length <= 1200) {
				// A purpose clause can describe what is preserved without referring to the object after the comma.
				const dispute = mode === "grounded" ? text.replace(/^to keep [^,`]+,\s+/i, "") : text;
				recordDisputes(dispute, packageName, disputes);
				if (/\b(?:remove[ds]?|drop(?:s|ped)?|no longer|deprecates?|stopped|fix(?:ed|es)?)\b/i.test(text))
					lastAction = clause;
			}
			clauses.push(clause);
			priorClause = clause;
		}
	}

	function conflicted(c: Change) {
		if (denied && c.changeType === "removal") return true;
		if (c.evidenceLevel === "insufficient") return false;
		return (
			disputes
				.get(c.exportName)
				?.some(
					(d) =>
						(d.kind === "any" || d.kind === c.changeType) &&
						(!d.entry || c.evidenceLevel !== "path_verified" || d.entry === c.importPath),
				) ?? false
		);
	}
	return { clauses, headers, conflicted, excluded, duplicates, qualified };
}

function recordDisputes(text: string, packageName: string, disputes: Map<string, Dispute[]>) {
	// "Fix X not returning" describes the defect. "X has not changed" contradicts the fix.
	if (
		!/\b(?:not|never|still|retain(?:s|ed)?|kept|keep|remains?|revert(?:s|ed)?|restore[ds]?|unchanged|withdrawn|cancelled|continues? to)\b|n['’]t\b/i.test(
			text,
		)
	)
		return;
	if (/^fix(?:es|ed)?[: ]/i.test(text) && !/\b(?:revert|restore|withdraw|cancel|not fixed)/i.test(text)) return;
	const path =
		/(?:\b(?:from|in) (?:the )?(?:entry point |module )?|^)(['"`])([^'"`]+)\1(?: (?:still|continues? to|does not)\b|[.;]?$)/i.exec(
			text,
		)?.[2];
	const entry = path && packageOf(path) === packageName ? path : undefined;
	const kind = /\b(?:remove[ds]?|removal|drop(?:s|ped)?|exports?|exported|available|exposes?)\b/i.test(text)
		? "removal"
		: /\bdeprecat(?:e[ds]?|ion)\b/i.test(text)
			? "deprecation"
			: /\b(?:behaviou?r|changed|unchanged)\b/i.test(text)
				? "behavior"
				: "any";
	const names = new Set<string>();
	for (const match of text.matchAll(/`([a-z_$][\w$]*)(?:\(\))?`/gi)) if (match[1] !== entry) names.add(match[1]);
	// Unquoted names can veto a fact, but can never supply positive evidence.
	const plain =
		/\b(?:remove|drop|deprecate|restore|keep|retain|exports?) (?:the )?(?:(?:named )?(?:function|export) )?["']?([a-z_$][\w$]*)\b/i.exec(
			text,
		)?.[1];
	if (plain) names.add(plain);
	const passive =
		/\b([a-z_$][\w$]*) (?:is|was|has) (?:not|never|still) (?:been )?(?:available|exported|removed|dropped|deprecated)\b/i.exec(
			text,
		)?.[1];
	if (passive) names.add(passive);
	for (const name of names) {
		const items = disputes.get(name) ?? [];
		items.push({ kind, entry });
		disputes.set(name, items);
	}
}

function classify(origin: Origin, packageName: string, version: string): Change | undefined {
	const statement = origin.evidenceSnippet.replace(/[.;]$/, "").replace(/^breaking(?: changes?)?:\s*/i, "");
	if (/^fix(?:es|ed)?[: ]|^(?:requires? )?node\b/i.test(statement))
		return nonExportChange(origin, statement, packageName);
	const current = currentStatement(statement, version);
	if (!current) return;
	const action = readAction(current);
	if (!action || !validActor(action.subject)) return;
	const { object, entry } = splitPath(action.object);
	const exportName = readExport(object);
	if (!exportName || (entry && action.entry)) return;
	const importPath = action.entry ?? entry;
	const change = { ...origin, changeType: action.kind, exportName };
	if (importPath === undefined) {
		if (!lookup.check({ packageName, exportName })) return;
		return { ...change, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	}
	if (packageOf(importPath) !== packageName || !lookup.check({ packageName, exportName, importPath })) return;
	return { ...change, evidenceLevel: "path_verified", reason: "explicit_import_path", importPath };
}

// Scope the time claim to this release, ignoring words inside quoted symbols and module paths.
function currentStatement(text: string, version: string) {
	const prose = text.replace(/`[^`]*`|"[^"]*"/g, "");
	if (
		/\b(?:if|unless|except|might|may|could|would|should|will|never|not|planning|planned|future|proposed|intend|reverted|withdrawn)\b|n['’]t\b/i.test(
			prose,
		)
	)
		return;
	const subject = /^(?:(?:in|with) )?(?:(?:version|release) v?|v)(\d+(?:\.\d+){0,2}),?\s+/i.exec(text);
	if (subject) {
		const number = subject[1];
		if (version !== number && !version.startsWith(`${number}.`)) return;
		return text.slice(subject[0].length);
	}
	return text;
}

// The finite verb determines voice and action. "deprecated" inside a noun phrase is not a second event.
function readAction(text: string): Action | undefined {
	const entry = /\s+(?:no longer (?:exports?|exposes?|provides?|re-exports?)|stopped (?:exporting|exposing))\s+/i.exec(
		text,
	);
	if (entry) {
		const before = text.slice(0, entry.index);
		const path =
			/^(?:the )?(?:(?:entry point|module|package) )?(['"`])([^'"`]+)\1(?: (?:entry point|module|package))?$/i.exec(
				before,
			);
		return {
			kind: "removal",
			subject: path ? "" : before,
			object: text.slice(entry.index + entry[0].length),
			entry: path?.[2],
		};
	}
	const passive =
		/\s+(?:was|is|has (?:now )?been)\s+(?:now\s+)?(removed|dropped|deprecated|no longer (?:exported|available|exposed))(?=\s|$)/i.exec(
			text,
		);
	if (passive) {
		const kind = passive[1].toLowerCase() === "deprecated" ? "deprecation" : "removal";
		return {
			kind,
			subject: "",
			object: text.slice(0, passive.index) + text.slice(passive.index + passive[0].length),
		};
	}
	const verb = /(?:^|\s)(remove[ds]?|drop(?:s|ped)?|deprecate[ds]?|no longer exports?)\s+/i.exec(text);
	if (!verb) return;
	const kind = /^deprecate/i.test(verb[1]) ? "deprecation" : "removal";
	return { kind, subject: text.slice(0, verb.index), object: text.slice(verb.index + verb[0].length) };
}

// Reject unrelated subjects, including instructions to the reader.
function validActor(subject: string) {
	const actor = subject.replace(/(?:^| )(?:now|finally|also|officially)$/i, "");
	return !actor || /^(?:we(?: have|['’]ve)?|this (?:release|version|update))$/i.test(actor);
}

function splitPath(object: string) {
	const text = object.replace(/ after (?:the )?(?:transition|migration|move|switch) to [\w.-]+$/i, "");
	const suffix =
		/ (?:from|in) (?:the )?(?:(?:public |named )?exports? (?:of|from) |(?:entry point|module|package) )?(['"`])([^'"`]+)\1(?: entry point| module)?$/i.exec(
			text,
		);
	return suffix ? { object: text.slice(0, suffix.index), entry: suffix[2] } : { object: text, entry: undefined };
}

function readExport(object: string) {
	const name = /`([a-z_$][\w$]*)`/i.exec(object);
	if (!name || name[1] === "default") return;
	const before = object.slice(0, name.index).trimEnd();
	const after = object.slice(name.index + name[0].length).trimStart();
	// Consume the entire noun phrase. A field of an API is not the export of its owner.
	if (
		before.length > 0 &&
		before
			.split(/\s+/)
			.some(
				(word) => !/^(?:the|an?|previously|deprecated|legacy|old|public|named|function|export|symbol)$/i.test(word),
			)
	)
		return;
	if (after && !/^(?:export|function|symbol)$/i.test(after)) return;
	return name[1];
}

function nonExportChange(origin: Origin, text: string, packageName: string): Change | undefined {
	const runtime = /^(requires? )?node(?:\.js)? v?\d+(?:\.\d+){0,2}\+([- ]only)?$/i.exec(text);
	if (runtime && (runtime[1] || runtime[2]))
		return { ...origin, changeType: "breaking", evidenceLevel: "insufficient", reason: "missing_export_name" };
	const fix = /^fix(?:es|ed)?[: ]+(.+)/i.exec(text)?.[1];
	if (
		!fix ||
		/\b(?:not fixed|documentation|examples?|tests?|benchmark|performance|typo|planned|future|proposed|might fix)\b/i.test(
			fix,
		)
	)
		return;
	// Modal words in the effect describe past faulty behavior. They cannot authorize a future action.
	const detail = fix.replace(/\s+\(#\d+(?:, [^()]+)?\)/g, "");
	if (
		!/\b(?:when|if|for|on|instead of|caus(?:e|ed|ing))\b/i.test(detail) ||
		!/\b(?:appl(?:y|ies|ying|ied)|return(?:s|ed|ing)?|throw(?:s|n|ing)?|reject(?:s|ed|ing)?|skip(?:s|ped|ping)?|ignor(?:e|es|ed|ing)|render(?:s|ed|ing)?|read(?:s|ing)?|writ(?:e|es|ing)|fail(?:s|ed|ing)?)\b/i.test(
			detail,
		)
	)
		return;
	const name =
		/^(?:(?:(?:a |the )?(?:bug|issue|error) (?:in|with)|(?:the )?function) )?`([a-z_$][\w$]*)(?:\(\))?`(?=\s)/i.exec(
			detail,
		);
	if (
		name &&
		!/^\s*(?:option|parameter|property|attribute|method|field)\b/i.test(detail.slice(name[0].length)) &&
		(/^(?:(?:a |the )?(?:bug|issue|error) (?:in|with)|(?:the )?function) /i.test(detail) || name[0].includes("()")) &&
		lookup.check({ packageName, exportName: name[1] })
	)
		return {
			...origin,
			changeType: "behavior",
			exportName: name[1],
			evidenceLevel: "symbol_only",
			reason: "missing_import_path",
		};
	return { ...origin, changeType: "behavior", evidenceLevel: "insufficient", reason: "missing_export_name" };
}
