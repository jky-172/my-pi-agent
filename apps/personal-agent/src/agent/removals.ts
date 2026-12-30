// Resolve explicit export removals in the release itself, before considering any model claims.
import { compile } from "@earendil-works/pi-schema";
import { packageOf } from "../analysis/import-index.ts";
import type { Change } from "../extraction.ts";
import { usageParams } from "../tools/find-symbol-usage.ts";

const excluded =
	/\b(?:docs?|documentation|examples?|samples?|tests?|types?|plans?|planned|upcoming|future|proposed|next|unreleased|roadmap|reverted|hypothetical|not|non[- ]breaking)\b/i;
const dispute =
	/\b(?:not|never|still|remain(?:s|ed)?|retain(?:s|ed)?|kept|keep|unchanged|revert(?:s|ed)?|restore[ds]?|will|might|planned|future|except|instead of)\b|n['’]t\b/i;
const bullet = /^(?:[-*+]|\d+\.)[ \t]+/;
export const blanketDenial =
	/\b(?:no exports? (?:were |was |have been )?removed|removed no exports?|(?:this|these|those|the above) (?:removals?|changes?) (?:were|was|are|is) (?:reverted|cancelled|hypothetical|planned|incorrect))\b/i;

// A list is one citation but potentially many independent removals. Preserve other clauses,
// including weak evidence for which the release never supplied an entry point.
export function refineRemovals(body: string, releaseId: number, packageName: string, clauses: Change[]) {
	// HTML containers and blanket retractions prevent proving the scope of any removal.
	if (/<!--|<(?:pre|code|script|style)\b/i.test(body) || blanketDenial.test(body))
		return clauses.filter((c) => c.changeType !== "removal");
	const lines = body.split(/\r\n?|\n/);
	const { blocked, denied, occurrences, headings } = removalContext(lines);
	const replaced = new Set<number>();
	const additions: Change[] = [];
	for (const [i, raw] of lines.entries()) {
		const line = raw.trimEnd();
		const quote = line.replace(bullet, "");
		if (blocked.has(i + 1) || !/^removed? /i.test(quote) || quote.length > 1200) continue;
		const parsed = explicitRemoval(quote, packageName);
		if (!parsed) continue;
		if (hasQualification(quote, lines[i + 1]?.trimEnd())) {
			blocked.add(i + 1);
			continue;
		}
		const sourceLocation = { line: i + 1, column: line.length - quote.length + 1 };
		replaced.add(i + 1);
		if (occurrences.get(quote) !== 1) continue;
		for (const exportName of parsed.names) {
			if (denied.has(exportName)) continue;
			const heading = headings.get(i + 1);
			if (heading) replaced.add(heading);
			additions.push({
				releaseId,
				sourceLocation,
				evidenceSnippet: quote,
				changeType: "removal",
				exportName,
				importPath: parsed.importPath,
				evidenceLevel: "path_verified",
				reason: "explicit_import_path",
			});
		}
	}
	const retained = clauses.filter((c) => {
		if (replaced.has(c.sourceLocation.line)) return false;
		if (c.changeType !== "removal") return true;
		if (blocked.has(c.sourceLocation.line)) return false;
		return (
			c.evidenceLevel === "insufficient" ||
			(!denied.has(c.exportName) && (occurrences.get(c.evidenceSnippet) ?? 1) === 1)
		);
	});
	return retained.concat(additions);
}

// A wrapped exception or qualification cannot be discarded by citing the first line.
function hasQualification(quote: string, next: string | undefined) {
	if (!next || bullet.test(next) || /^(?:(?:#{1,6}|removed?) |\s*(?:`{3,}|~{3,}))/i.test(next)) return false;
	if (
		/^\s*(?:but|except|unless|only|if|when|for|from|and|as|will|not|or|in (?:a |the )?(?:future|next|v\d+|tests?|examples?|docs?))\b/i.test(
			next,
		)
	)
		return true;
	if (quote.endsWith(".")) return false;
	// An author credit or nested migration instruction starts a new item.
	return !/^\s+(?:(?:submitted|authored|contributed) by\b|[-+*] (?:use|import|migrate|switch)\b)/i.test(next);
}

// Scan the entire source. In particular, corrections can follow the list they disavow.
export function removalContext(lines: string[]) {
	const blocked = new Set<number>();
	const denied = new Set<string>();
	const occurrences = new Map<string, number>();
	const headings = new Map<number, number>();
	let fence = "";
	let excludedDepth: number | undefined;
	let heading: number | undefined;
	let preamble = false;
	let inline = false;
	for (const [i, raw] of lines.entries()) {
		const line = raw.trimEnd();
		const quote = line.replace(bullet, "");
		if (/\bremoved?\b/i.test(quote)) occurrences.set(quote, (occurrences.get(quote) ?? 0) + 1);
		const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence || marker) {
			if (!fence) fence = marker ?? "";
			else if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
			blocked.add(i + 1);
			continue;
		}
		const inside = inline;
		if ((line.match(/`+/g)?.length ?? 0) % 2) inline = !inline;
		if (inside || inline) {
			blocked.add(i + 1);
			continue;
		}
		if (dispute.test(line)) {
			for (const word of line.match(/[a-z_$][\w$]*/gi) ?? []) denied.add(word);
		}
		const title = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
		if (title) {
			const depth = title[1].length;
			if (!excludedDepth || depth <= excludedDepth) excludedDepth = excluded.test(title[2]) ? depth : undefined;
			heading = /^breaking(?: changes?)?:?$/i.test(title[2]) ? i + 1 : undefined;
			preamble = false;
		}
		if (
			!title &&
			(/^(?:examples?|documentation|plans?|roadmap|unreleased)$/i.test(line) ||
				(line.endsWith(":") && (excluded.test(line) || dispute.test(line))))
		)
			preamble = true;
		if (excludedDepth || preamble || title || /^(?: {4}|\t)/.test(line)) blocked.add(i + 1);
		else if (heading && /^removed? /i.test(quote)) headings.set(i + 1, heading);
	}
	return { blocked, denied, occurrences, headings };
}

const usage = compile(usageParams);
const single =
	/^removed? (?:the )?(?:export )?`([a-z_$][\w$]*)`(?: export)? from (['"`])([^'"`]+)\2(?: and make `[a-z_$][\w$]*` (?:a )?required (?:property|option|parameter)(?: (?:on|for) `[a-z_$][\w$]*`(?: construction)?)?)?\.?$/i;
const multiple = /^removed? exports? from (['"`])([^'"`]+)\1: (.+?)\.?$/i;

function explicitRemoval(quote: string, packageName: string) {
	const list = multiple.exec(quote);
	const one = list ? null : single.exec(quote);
	const importPath = list?.[2] ?? one?.[3];
	if (!importPath || packageOf(importPath) !== packageName) return;
	const names = list ? list[3].split(/,[ \t]*/).map((part) => part.replace(/^`([^`]+)`$/, "$1")) : [one?.[1] ?? ""];
	// Apply the same wire grammar as the lookup tool to the untrusted release text.
	if (
		names.length > 64 ||
		new Set(names).size !== names.length ||
		names.some((exportName) => exportName === "default" || !usage.check({ packageName, importPath, exportName }))
	)
		return;
	return { importPath, names };
}
