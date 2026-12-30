// Derive source-bound statements from the whole release before matching any model-supplied quote.
import { compile } from "@earendil-works/pi-schema";
import { packageOf } from "../analysis/import-index.ts";
import type { Change } from "../extraction.ts";
import { usageParams } from "../tools/find-symbol-usage.ts";
import { blanketDenial, removalContext } from "./removals.ts";

const bullet = /^(?:[-*+]|\d+\.)[ \t]+/;
const boundary = /(?<=[.;])\s+/;
const qualification =
	/^(?:but|except|unless|only|if|when|for|from|and|as|will|not|or|however|instead|provided|in (?:a |the )?(?:future|next|v\d+|tests?|examples?|docs?))\b/i;
const hypothetical =
	/\b(?:suppose|imagine|would|could|might|planned|future|upcoming|proposed|hypothetical|revert(?:ed|s)?|restored?|except|unless|in (?:the )?next (?:version|release)|for (?:testing|example)|(?:do|did|was|were|has|is) not|will not)\b/i;
const retraction =
	/\b(?:this|that|these|it|the above|the (?:change|removal))\b.{0,40}\b(?:reverted|cancelled|withdrawn|not (?:true|removed)|still (?:available|exported)|only (?:in|for|applies)|applies only|an example)\b/i;
const preamble =
	/^(?:imagine|suppose|if|examples?|for example|hypothetically|(?:in )?(?:a |the )?(?:future|next|proposed|planned|unreleased) (?:release|version)|(?:this|the following) (?:is|was|are|were) (?:an? )?(?:example|proposal|simulation))\b/i;

/** A whole line and its unique change sentence cite one fact, never two coverage obligations. */
export function naturalClauses(
	body: string,
	releaseId: number,
	packageName: string,
	clauses: Change[],
	sentences?: Map<Change, string>,
) {
	if (/<!--|<(?:pre|code|script|style)\b/i.test(body)) return [];
	const lines = body.split(/\r\n?|\n/);
	const { blocked } = removalContext(lines);
	// Scope a contradiction to the words in its sentence, so that a separate "unchanged" note
	// about another property cannot veto an explicit deletion on the same line.
	const { denied } = removalContext(lines.flatMap((line) => line.split(boundary)));
	const retracted = blanketDenial.test(body) || retraction.test(body);
	const seen = new Set<string>(),
		duplicates = new Set<string>();
	for (const line of lines) {
		const quote = line.trim().replace(bullet, "");
		for (const sentence of quote.split(boundary)) {
			if (seen.has(sentence)) duplicates.add(sentence);
			seen.add(sentence);
		}
	}
	const additions: Change[] = [];
	const original = new Map<number, Change[]>();
	for (const clause of clauses) {
		const { line } = clause.sourceLocation;
		const existing = original.get(line);
		if (existing) existing.push(clause);
		else original.set(line, [clause]);
	}
	const replaced = new Set<Change>();
	let breaking: number | undefined;
	let previous = "";
	for (const [i, raw] of lines.entries()) {
		const line = i + 1;
		const heading = /^ {0,3}#{1,6}\s+(.+)$/.exec(raw);
		if (heading) breaking = /^breaking(?: changes?)?:?$/i.test(heading[1]) ? line : undefined;
		const prior = original.get(line) ?? [];
		const quote = raw.trim().replace(bullet, "");
		const restricted = preamble.test(previous);
		if (quote) previous = quote;
		if (blocked.has(line)) {
			if (!heading) for (const c of prior) replaced.add(c);
			continue;
		}
		if (!quote || quote.length > 1200) continue;
		const parts = quote.split(boundary);
		const next = lines[i + 1]?.trim();
		if (
			restricted ||
			hypothetical.test(quote) ||
			parts.some((s) => preamble.test(s) || qualification.test(s)) ||
			(next && qualification.test(next))
		) {
			for (const c of prior) if (c.changeType === "removal") replaced.add(c);
			continue;
		}
		const evidence = { releaseId, evidenceSnippet: quote, sourceLocation: { line, column: raw.indexOf(quote) + 1 } };
		const matches: { change: Change; sentence: string }[] = [];
		for (const sentence of parts) {
			if (duplicates.has(sentence)) continue;
			const subject = sentence.replace(/[.;]$/, "");
			const removal = removedExport(subject, packageName);
			if (removal && !retracted && !denied.has(removal.exportName)) {
				matches.push({ change: { ...evidence, ...removal }, sentence });
			} else {
				const changeType = environmentOrBehavior(subject);
				if (changeType)
					matches.push({
						change: { ...evidence, changeType, evidenceLevel: "insufficient", reason: "missing_export_name" },
						sentence,
					});
			}
		}
		if (!matches.length) continue;
		// Preserve independent obligations on a mixed line, including renames and deprecations.
		for (const c of prior) {
			if (
				matches.some(
					({ sentence, change }) =>
						c.evidenceSnippet === sentence ||
						(c.evidenceSnippet === quote &&
							c.changeType === change.changeType &&
							c.evidenceLevel === "insufficient"),
				)
			)
				replaced.add(c);
		}
		const mixed = matches.length > 1 || prior.some((c) => !replaced.has(c));
		if (breaking)
			for (const c of original.get(breaking) ?? [])
				if (c.changeType === "breaking" && c.evidenceLevel === "insufficient") replaced.add(c);
		for (const { change, sentence } of matches) {
			if (mixed) {
				change.evidenceSnippet = sentence;
				change.sourceLocation = { line, column: raw.indexOf(sentence) + 1 };
			} else if (sentence !== quote) sentences?.set(change, sentence);
			additions.push(change);
		}
	}
	return clauses.filter((c) => !replaced.has(c) && !(retracted && c.changeType === "removal")).concat(additions);
}

const lookup = compile(usageParams);
const entryFirst =
	/^(?:the )?(?:(?:entry point|module|package) )?(['"`])([^'"`]+)\1(?: (?:entry point|module|package))? (?:no longer (?:exports|exposes|provides|re-exports)|stopped (?:exporting|exposing)) (?:the )?(?:named )?(?:(?:function|export|symbol) )?`([a-z_$][\w$]*)`(?: function| export)?$/i;
const active =
	/^(?:(?:we(?: have|'ve)?|this (?:release|version)) )?(?:remove[ds]?|drop(?:ped|s)?|no longer export[s]?) (?:the )?(?:named )?(?:(?:export|function|symbol) )?`([a-z_$][\w$]*)`(?: export| function| symbol)?$/i;
const passive =
	/^(?:the )?(?:named )?(?:(?:export|function|symbol) )?`([a-z_$][\w$]*)`(?: export| function| symbol)? (?:(?:is|was|has been) (?:removed|dropped)|is no longer (?:exported|available|exposed))$/i;
const pathSuffix =
	/ (?:from|in) (?:the )?(?:(?:entry point|module|package) )?(['"`])([^'"`]+)\1(?: entry point| module)?$/i;
type Removal =
	| Omit<Extract<Change, { evidenceLevel: "path_verified" }>, "releaseId" | "evidenceSnippet" | "sourceLocation">
	| Omit<Extract<Change, { evidenceLevel: "symbol_only" }>, "releaseId" | "evidenceSnippet" | "sourceLocation">;

function removedExport(text: string, packageName: string): Removal | undefined {
	// Strip only a bounded non-conditional migration rationale. The cited text remains unchanged.
	const statement = text.replace(/ after (?:the )?(?:transition|migration|move|switch) to [\w.-]+$/i, "");
	const entry = entryFirst.exec(statement);
	const suffix = pathSuffix.exec(statement);
	const action = suffix ? statement.slice(0, suffix.index) : statement;
	const exportName = entry?.[3] ?? active.exec(action)?.[1] ?? passive.exec(action)?.[1];
	if (!exportName || exportName === "default") return;
	const importPath = entry?.[2] ?? suffix?.[2];
	if (!importPath) {
		if (!lookup.check({ packageName, exportName })) return;
		return { changeType: "removal", exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	}
	if (packageOf(importPath) !== packageName || !lookup.check({ packageName, exportName, importPath })) return;
	return {
		changeType: "removal",
		exportName,
		importPath,
		evidenceLevel: "path_verified",
		reason: "explicit_import_path",
	};
}

const drop =
	/^(?:(?:we|this release) )?(?:drop(?:s|ped)?|remove[ds]?|end(?:ed|s)?) (?:official )?(?:support for (.+)|(.+) support)$/i;
const runtime =
	/^node(?:\.js)? v?\d+(?:\.\d+){0,2}(?:(?:, ?| (?:and|or|through|to) | ?- ?)v?\d+(?:\.\d+){0,2})*(?: (?:and|or) (?:below|earlier|older))?$/i;
const format =
	/^(?:(?:(?:this|the) (?:package|library|module)|it) (?:is |has become ))?(?:now )?(?:pure esm|esm[- ]only|only (?:supports? |ships? )?(?:esm|es modules))$/i;
const behavior =
	/^(?:fix(?:ed|es)?[: ]+)?(?:falls? back to|returns?|throws?|ignores?|rejects?|renders?|skips?) \S.+ (?:when|if|instead of) \S.+$/i;

function environmentOrBehavior(text: string) {
	// Commit hashes and GitHub issue references are metadata, never evidence of an export.
	const statement = text
		.replace(
			/(?:\s+(?:\((?:#\d+|[\da-f]{7,40}|\[(?:#\d+|[\da-f]{7,40})\]\(https:\/\/[^()\s]+\))\)|[\da-f]{7,40}))+$/i,
			"",
		)
		.trimEnd()
		.replace(/\.$/, "");
	const ended = drop.exec(statement);
	const target = ended?.[1] ?? ended?.[2];
	if (format.test(statement) || (target && (runtime.test(target) || /^(?:commonjs|cjs)$/i.test(target))))
		return "breaking";
	if (
		behavior.test(statement) &&
		!/\b(?:not|still|unchanged|documentation|example|test|might|will)\b/i.test(statement)
	)
		return "behavior";
}
