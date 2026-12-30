// Deterministic English release-note baseline. Untrusted Markdown is only read as text.
import { int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-schema";
import type { Release } from "./releases.ts";

export const baselineVersion = "rules-1";
export const extractorVersion = "rules-2";
export type ExtractorVersion = typeof baselineVersion | typeof extractorVersion;
const actions = ["removal", "breaking", "deprecation", "rename"] as const;
const symbol = str({ pattern: "^[A-Za-z_$][A-Za-z0-9_$]*$" });
const position = int({ minimum: 1 });
const source = {
	releaseId: int({ minimum: 1 }),
	evidenceSnippet: str({ minLength: 1 }),
	sourceLocation: obj({ line: position, column: position, sectionLine: opt(position) }),
};
const named = { ...source, changeType: oneOf(actions), exportName: symbol };
export const changeSchema = union([
	obj({
		...named,
		evidenceLevel: lit("path_verified"),
		importPath: str({ minLength: 1 }),
		reason: lit("explicit_import_path"),
	}),
	obj({
		...named,
		changeType: oneOf([...actions, "behavior", "planned_removal"]),
		evidenceLevel: lit("symbol_only"),
		reason: lit("missing_import_path"),
	}),
	obj({
		...source,
		changeType: oneOf([...actions, "behavior", "planned_removal", "other"]),
		evidenceLevel: lit("insufficient"),
		// Retain the exact second physical line separately from the cited action.
		qualification: opt(obj({ line: position, column: position, text: str({ minLength: 1, maxLength: 1200 }) })),
		reason: oneOf(["missing_export_name", "ambiguous_scope", "missing_change"]),
	}),
]);
export type Change = Static<typeof changeSchema>;

/** Display the full qualified statement without changing the evidence anchor used for scoring. */
export function evidenceText(change: Change) {
	return change.evidenceLevel === "insufficient" && change.qualification
		? `${change.evidenceSnippet}\n${change.qualification.text}`
		: change.evidenceSnippet;
}

const verbs = { remove: "removal", deprecate: "deprecation", rename: "rename", breaking: "breaking" } as const;

export function extractChanges(
	release: Pick<Release, "releaseId" | "rawBody">,
	packageName: string,
	version: ExtractorVersion = extractorVersion,
): Change[] {
	const lines = (release.rawBody ?? "").split(/\r\n?|\n/);
	const changes: Change[] = [];
	const disputed = new Set<string>();
	let fence = "";
	let sectionLine: number | undefined;
	let descriptiveSection = false;
	let breakingHeading: Change | undefined;
	for (const [index, line] of lines.entries()) {
		const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
			continue;
		}
		if (marker) {
			fence = marker;
			continue;
		}
		if (/^(?: {4}|\t)/.test(line)) continue;
		if (/^#{1,6}\s/.test(line)) {
			if (breakingHeading) changes.push(breakingHeading);
			breakingHeading = undefined;
			sectionLine = /^#+\s+behaviou?r changes?\s*$/i.test(line) ? index + 1 : undefined;
			descriptiveSection = /\b(?:docs?|documentation|examples?|types?|planned|upcoming|future|proposed)\b/i.test(
				line,
			);
		}
		// A denial can veto a claim, never supply a path for another sentence.
		const denials =
			/`([a-z_$][\w$]*)`(?: function| export)? (?:is |was |has |has been )?(?:not |still |never )(?:been )?(?:removed|deprecated|renamed|available|exported|supported)\b/gi;
		for (const denial of line.matchAll(denials)) disputed.add(denial[1]);
		if (version === extractorVersion) {
			for (const denial of line.matchAll(
				/(?:behaviou?r of )?`([a-z_$][\w$]*)(?:\(\))?`(?:'s behaviou?r)? (?:has not changed|is unchanged|does not change|remains unchanged)\b/gi,
			))
				disputed.add(denial[1]);
		}
		const bullet = /^\s*(?:[-*+]|\d+\.)\s+/.exec(line);
		const content = line.slice(bullet?.[0].length ?? 0);
		let offset = line.length - content.length;
		for (const part of content.split(/(?<=[.;])\s+(?=(?:remove|rename|deprecate|breaking|the `))/i)) {
			const evidenceSnippet = part.trim();
			const column = line.indexOf(evidenceSnippet, offset) + 1;
			offset = column - 1 + evidenceSnippet.length;
			if (!evidenceSnippet) continue;
			const behavior = bullet && sectionLine ? sectionLine : undefined;
			const location = { line: index + 1, column, ...(behavior && { sectionLine: behavior }) };
			const origin = { releaseId: release.releaseId, sourceLocation: location, evidenceSnippet };
			const subject =
				version === extractorVersion && !descriptiveSection ? behaviorSubject(evidenceSnippet) : undefined;
			const change: Change | undefined = subject
				? {
						...origin,
						changeType: "behavior",
						exportName: subject,
						evidenceLevel: "symbol_only",
						reason: "missing_import_path",
					}
				: classify(origin, packageName);
			if (!change) continue;
			// A heading on its own is evidence of an unspecified change, not an extra item over a list.
			if (/^#+\s+breaking changes?:?$/i.test(evidenceSnippet)) {
				breakingHeading = change;
			} else {
				breakingHeading = undefined;
				changes.push(change);
			}
		}
	}
	if (breakingHeading) changes.push(breakingHeading);
	return changes.map((change) => {
		if (change.evidenceLevel === "insufficient" || !disputed.has(change.exportName)) return change;
		const { releaseId, changeType, sourceLocation, evidenceSnippet } = change;
		return {
			releaseId,
			changeType,
			sourceLocation,
			evidenceSnippet,
			evidenceLevel: "insufficient",
			reason: "ambiguous_scope",
		};
	});
}

type Origin = Pick<Change, "releaseId" | "sourceLocation" | "evidenceSnippet">;

// Require the owner of the defaults or an explicit standalone call with a concrete effect.
// This grammar cannot establish an entry point, even if a file or link occurs later in the line.
function behaviorSubject(text: string) {
	if (/\b(?:no change|unchanged|edge cases?|documentation|would|might)\b|https?:\/\/|\]\(/i.test(text)) return;
	const defaults =
		/^options (?:of|for) `([a-z_$][\w$]*)`(?: (?:set to|with value) `[^`]+`)? now (?:use|fall back to) (?:`([a-z_$][\w$]*)`'s|its) defaults?\b/i.exec(
			text,
		);
	if (defaults) return !defaults[2] || defaults[2] === defaults[1] ? defaults[1] : undefined;
	const fixed =
		/^fix(?:ed)? `([a-z_$][\w$]*)\(\)` (?:not (?:running|reading|writing|returning|opening|sending|executing)|failing to (?:run|read|write|return|open|send|execute)) \S/i.exec(
			text,
		);
	const changed = /^`([a-z_$][\w$]*)\(\)` now (?:returns|throws|writes|reads|runs|rejects|accepts|uses) \S/i.exec(
		text,
	);
	return (fixed ?? changed)?.[1];
}

function classify(origin: Origin, packageName: string): Change | undefined {
	const text = origin.evidenceSnippet.replace(/^#+\s+/, "").replace(/[.;]$/, "");
	if (/^(?:docs?|documentation|thanks|chore|tests?)\b/i.test(text)) return;
	const breaking = /^breaking(?: changes?)?\b/i.test(text);
	const clause = text.replace(/^breaking(?: changes?)?\s*:\s*/i, "");
	const active = /^(remove|deprecate|rename)d?\s+(?:the\s+)?(?:export\s+|function\s+)?`([a-z_$][\w$]*)`(.*)$/i.exec(
		clause,
	);
	const passive =
		/^(?:the\s+)?`([a-z_$][\w$]*)`(?: function| export)? (?:is|was|has been) (remove|deprecate|rename)d\b(.*)$/i.exec(
			clause,
		);
	const breakingSymbol = /^(breaking)(?: change)?\s*:\s*`([a-z_$][\w$]*)`(.*)$/i.exec(text);
	const match = active ?? passive ?? breakingSymbol;
	if (match) {
		const action = match[passive ? 2 : 1].toLowerCase();
		if (action !== "remove" && action !== "deprecate" && action !== "rename" && action !== "breaking") return;
		const exportName = match[passive ? 1 : 2];
		const changeType = verbs[action];
		const suffix = match[3].trim();
		const scope = changeType === "rename" ? suffix.replace(/^to `[a-z_$][\w$]*`\s*/i, "") : suffix;
		if (!scope)
			return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
		// A package name only constrains an explicit path. It never supplies missing text.
		const path = /^(?:from|in) `([^`]+)`$/i.exec(scope)?.[1];
		if (
			path &&
			(path === packageName || path.startsWith(`${packageName}/`)) &&
			/^(?:@[\w-]+\/)?[\w-]+(?:\/[\w-]+)*$/.test(path)
		) {
			return {
				...origin,
				changeType,
				exportName,
				importPath: path,
				evidenceLevel: "path_verified",
				reason: "explicit_import_path",
			};
		}
		return { ...origin, changeType, evidenceLevel: "insufficient", reason: "ambiguous_scope" };
	}

	const insufficient = { ...origin, evidenceLevel: "insufficient", reason: "missing_export_name" } as const;
	if (breaking) return { ...insufficient, changeType: "breaking" };
	if (
		/^(?:see\s+)?(?:PR\s*#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+|\[[^\]]*\]\(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\))$/i.test(
			text,
		)
	) {
		return { ...insufficient, changeType: "other", reason: "missing_change" };
	}
	if (origin.sourceLocation.sectionLine && /\b(?:now|no longer)\b/i.test(text))
		return { ...insufficient, changeType: "other" };
	if (/^(?:changed?|updated?)\s+(?:the\s+)?API\b/i.test(text)) return { ...insufficient, changeType: "other" };
	const verb = /^(remove|deprecate|rename)d? (?:the )?(?:API\b|function\b|export\b|`)/i
		.exec(clause)?.[1]
		.toLowerCase();
	if (verb === "remove" || verb === "deprecate" || verb === "rename")
		return { ...insufficient, changeType: verbs[verb] };
}
