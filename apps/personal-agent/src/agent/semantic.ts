// Bind each proposed action to its own source evidence. Weak notices never authorize an import path.
import { compile } from "@earendil-works/pi-schema";
import type { Change } from "../extraction.ts";
import { usageParams } from "../tools/find-symbol-usage.ts";
import { behaviorScope } from "./behavior-subjects.ts";
import { anchor, upstreamNotice } from "./grounded.ts";
import { assertedRepair, classifyEffect, qualifiedBreak, unconfirmedPeer, unsupportedWork } from "./release-effects.ts";
import { scopeOf } from "./release-facts.ts";
import type { Candidate } from "./verification.ts";

type Claim = Candidate["changes"][number];
type Policy = "clauses-8" | "clauses-9" | "clauses-10";
type Span = ReturnType<typeof scopeOf>["clauses"][number];
const lookup = compile(usageParams);

/** Resolve citations first, then evaluate each action without letting one proposal reserve an entire line. */
export function groundSemantic(
	body: string,
	releaseId: number,
	packageName: string,
	version: string,
	claims: Claim[],
	facts: Change[],
	sentences: Map<Change, string>,
	bindings: Map<Claim, Change>,
	revision: Policy | "clauses-11" | "clauses-12" | "clauses-13",
	diagnostics?: Map<Claim, string>,
	subjects?: Map<Claim, string[]>,
) {
	const binding = revision === "clauses-12" || revision === "clauses-13";
	const effects = revision === "clauses-11" || binding;
	const policy = effects ? "clauses-10" : revision;
	if (/<!--|<(?:pre|code|script|style)\b/i.test(body)) {
		for (const claim of claims) diagnostics?.set(claim, "unsafe_container");
		return false;
	}
	const lines = body.split(/\r\n?|\n/);
	// Repository URLs in version headings may contain "types" or "docs". Only the heading text scopes its children.
	const context = lines.map((l) => (/^ {0,3}#{1,6}\s/.test(l) ? l.replace(/\]\([^)]*\)/g, "]") : l));
	const scope = scopeOf(context, packageName, "grounded");
	const spans = scope.clauses
		.filter((s) => !scope.excluded.get(s.line)?.has(s.column) && !scope.duplicates.has(s.text))
		.flatMap(splitActions);
	const citations = locateCitations(claims, lines, spans);
	const qualified = binding ? qualifiedActions(scope, lines, releaseId, claims) : undefined;
	// A legacy fix pattern can also match build and documentation work. Apply the same semantics
	// to those weak observations before using them for coverage or acceptance.
	for (let i = facts.length - 1; i >= 0; i--) {
		const fact = facts[i];
		if (fact.changeType !== "behavior") continue;
		if (!supportedBehavior(sentences.get(fact) ?? fact.evidenceSnippet, version, policy)) facts.splice(i, 1);
	}

	// Independent facts are extracted from the reviewed document, even for an empty proposal.
	// They have their own coverage obligations and never turn a mismatched label into a model hit.
	if (policy === "clauses-10") {
		for (const span of spans) {
			if (span.text.length > 1200 || !/\bvalidation\b/i.test(span.text)) continue;
			const exportName = validationTarget(span, lines, policy);
			if (!exportName || exportName === "default" || !lookup.check({ packageName, exportName })) continue;
			if (!uniqueCitation(span.quote, span.line, lines)) continue;
			if (!supportedBehavior(span.text, version, policy)) continue;
			const fact: Change = {
				releaseId,
				sourceLocation: { line: span.line, column: span.column },
				evidenceSnippet: span.quote,
				changeType: "behavior",
				exportName,
				evidenceLevel: "symbol_only",
				reason: "missing_import_path",
			};
			if (
				scope.conflicted(fact) ||
				facts.some(
					(f) =>
						f.sourceLocation.line === span.line &&
						f.changeType === "behavior" &&
						f.evidenceLevel !== "insufficient" &&
						f.exportName === exportName,
				)
			)
				continue;
			facts.push(fact);
		}
	}

	for (const p of claims) {
		const pair = qualified?.get(p.evidenceSnippet);
		if (pair) {
			if (!matches(p, pair)) {
				diagnostics?.set(p, "qualified_claim_mismatch");
				continue;
			}
			if (!facts.includes(pair)) {
				const header = scope.headers.get(pair.sourceLocation.line);
				const placeholder = facts.findIndex(
					(c) =>
						c.sourceLocation.line === header && c.changeType === "breaking" && c.evidenceLevel === "insufficient",
				);
				if (placeholder >= 0) facts.splice(placeholder, 1);
				facts.push(pair);
			}
			bindings.set(p, pair);
			diagnostics?.set(p, "qualified_breaking_change");
			continue;
		}
		const cited = citations.get(p.evidenceSnippet);
		if (!cited) {
			diagnostics?.set(p, "citation_out_of_scope");
			continue;
		}
		const { line, quote } = cited[0];
		if (
			binding &&
			/^(?:as long as|provided(?: that)?|if|when|unless)\b/i.test(quote) &&
			p.changeType === "breaking"
		) {
			diagnostics?.set(p, "qualification_only");
			continue;
		}
		if (revision === "clauses-13") {
			if (p.changeType === "breaking" && unconfirmedPeer(cited[0], lines)) {
				diagnostics?.set(p, "no_mandatory_peer_requirement");
				continue;
			}
			if (
				p.changeType === "behavior" &&
				/\bshould(?:n['’]t)?\b/i.test(mask(readable(quote))) &&
				!assertedRepair(cited[0], lines)
			) {
				diagnostics?.set(p, "unconfirmed_delivery");
				continue;
			}
			if (
				p.changeType === "behavior" &&
				p.exportName !== null &&
				classifyEffect(cited[0], lines, revision)?.basis === "conditional_cleanup"
			) {
				diagnostics?.set(p, "unbound_behavior_subject");
				continue;
			}
		}
		if (effects && p.changeType === "behavior" && p.exportName === null && unsupportedWork(quote)) {
			diagnostics?.set(p, "no_external_effect");
			continue;
		}
		const scoped = binding && p.changeType === "behavior" ? behaviorScope(cited, p.exportName) : undefined;
		if (scoped && !scoped.allowed.length) {
			diagnostics?.set(p, p.exportName === null ? "missing_behavior_subject" : "unbound_behavior_subject");
			subjects?.set(p, scoped.missing);
			continue;
		}
		const row = scoped?.allowed ?? cited;
		const existing = facts.find((f) => {
			if (f.sourceLocation.line !== line || !matches(p, f)) return false;
			const source = sentences.get(f) ?? f.evidenceSnippet;
			return (source === quote && row.length === cited.length) || row.some((s) => s.text === source);
		});
		let fact = existing;
		if (!fact) {
			for (const span of row) {
				const change = assess(p, span, packageName, version, lines, policy, diagnostics, scoped);
				if (!change || !matches(p, change)) continue;
				if (scope.conflicted(change)) {
					diagnostics?.set(p, "conflicting_statement");
					continue;
				}
				fact = change;
				diagnostics?.delete(p);
				break;
			}
		}
		// The extra grammar can only prove an unnamed action. Never remove fields from a rejected claim.
		if (
			!fact &&
			effects &&
			p.exportName === null &&
			p.importPath === null &&
			(p.changeType === "behavior" || p.changeType === "breaking")
		) {
			for (const span of row) {
				const proof = classifyEffect(span, lines, revision);
				if (proof?.type !== p.changeType) continue;
				fact = {
					releaseId,
					sourceLocation: { line, column: span.column },
					evidenceSnippet: span.text,
					changeType: proof.type,
					evidenceLevel: "insufficient",
					reason: "missing_export_name",
				};
				diagnostics?.set(p, proof.basis);
				break;
			}
		}
		if (!fact) {
			if (
				policy === "clauses-10" &&
				p.changeType === "breaking" &&
				p.importPath === null &&
				facts.some(
					(f) =>
						f.sourceLocation.line === line &&
						f.evidenceSnippet === quote &&
						f.changeType === "behavior" &&
						f.evidenceLevel === "symbol_only" &&
						f.exportName === p.exportName,
				)
			)
				diagnostics?.set(p, "behavior_not_breaking");
			continue;
		}
		// Reuse the same object for exact duplicates, including proposals repeated in a different order.
		if (!sentences.has(fact)) sentences.set(fact, fact.evidenceSnippet);
		fact.evidenceSnippet = quote;
		fact.sourceLocation.column = p.evidenceSnippet.indexOf(quote) + 1;
		if (!existing) facts.push(fact);
		bindings.set(p, fact);
		const header = scope.headers.get(line);
		const placeholder = facts.findIndex(
			(c) =>
				c.evidenceLevel === "insufficient" &&
				((c.sourceLocation.line === header && c.changeType === "breaking") ||
					(c.sourceLocation.line === line &&
						c.changeType === "other" &&
						c.sourceLocation.sectionLine &&
						p.changeType === "behavior")),
		);
		if (placeholder >= 0) facts.splice(placeholder, 1);
	}
	return spans.some(
		(s) =>
			/`[a-z_$][\w$]*`/i.test(s.text) &&
			/\b(?:remove[ds]?|drop(?:ped|s)?|no longer exports?|deprecate[ds]?)\b/i.test(s.text) &&
			!/\b(?:not|never|still|kept|unchanged|planned|will|would)\b/i.test(s.text) &&
			!facts.some((c) => c.sourceLocation.line === s.line && (sentences.get(c) ?? c.evidenceSnippet) === s.text),
	);
}

// The whole release, never a second model claim, supplies the restriction. The model can only
// select the same complete anchor line as before. It cannot drop or edit the adjacent condition.
function qualifiedActions(scope: ReturnType<typeof scopeOf>, lines: string[], releaseId: number, claims: Claim[]) {
	const actions = new Map<string, Change>();
	const cited = new Set(claims.map((c) => c.evidenceSnippet));
	for (const [head, tail] of scope.qualified) {
		if (
			!cited.has(lines[head.line - 1]) ||
			scope.excluded.get(tail.line)?.has(tail.column) ||
			scope.duplicates.has(head.text) ||
			scope.duplicates.has(tail.text)
		)
			continue;
		if (!uniqueCitation(head.quote, head.line, lines) || !uniqueCitation(tail.quote, tail.line, lines)) continue;
		if (head.quote.length + tail.quote.length + 1 > 1200 || !qualifiedBreak(head, tail, lines)) continue;
		actions.set(lines[head.line - 1], {
			releaseId,
			sourceLocation: { line: head.line, column: head.column },
			evidenceSnippet: head.quote,
			qualification: { line: tail.line, column: tail.column, text: tail.text },
			changeType: "breaking",
			evidenceLevel: "insufficient",
			reason: "missing_export_name",
		});
	}
	return actions;
}

// Split only coordinated, affirmative export actions. A qualifier governing the first verb must
// never be lost by starting again at "and" in a denial, instruction, condition or future statement.
function splitActions(span: Span): Span[] {
	const text = span.text;
	if (
		!/^(?:we )?(?:removed?|dropped|deprecated?)\s/i.test(text) ||
		/\b(?:not|never|if|except|unless|still|may|will|reverted|only|instead|example|planned|future|might|would)\b|n['’]t\b|\?/i.test(
			mask(text),
		)
	)
		return [span];
	const parts = text.split(/,?\s+and\s+(?=(?:removed?|dropped|deprecated?)\s)/i);
	if (parts.length < 2 || parts.some((part) => !/`[\w$]+`/.test(part) || (part.match(/`/g)?.length ?? 0) % 2 !== 0))
		return [span];
	let from = 0;
	return parts.map((part) => {
		const offset = text.indexOf(part, from);
		from = offset + part.length;
		return { ...span, text: part, column: span.column + offset };
	});
}

function locateCitations(claims: Claim[], lines: string[], spans: Span[]) {
	const citations = new Map<string, Span[]>();
	for (const claim of claims) {
		const raw = claim.evidenceSnippet;
		if (citations.has(raw)) continue;
		const line = lines.indexOf(raw) + 1;
		const row = spans.filter((s) => s.line === line);
		const quote = row[0]?.quote;
		// Recheck at the verifier boundary, also used directly on archived candidates.
		if (!quote || !uniqueCitation(quote, line, lines)) continue;
		citations.set(raw, row);
	}
	return citations;
}

function uniqueCitation(quote: string, line: number, lines: string[]) {
	if (lines[line - 1].length > 1200 || lines.some((l, i) => i + 1 !== line && l.includes(quote))) return false;
	if (/^>|\b(?:hypothetical|withdrawn|this (?:change |fix )?(?:is|was) (?:an example|reverted))\b/i.test(quote))
		return false;
	let i = line;
	while (i < lines.length && !lines[i].trim()) i++;
	const next = lines[i]?.trim().replace(/^[-*+]\s+/, "");
	return (
		!next ||
		!/^(?:correction|erratum|(?:this|that|it|the above)\b.{0,40}\b(?:reverted|cancell?ed|withdrawn|not true))\b/i.test(
			next,
		)
	);
}

function matches(p: Claim, f: Change) {
	return (
		f.changeType === p.changeType &&
		(f.evidenceLevel === "insufficient" ? null : f.exportName) === p.exportName &&
		(f.evidenceLevel === "path_verified" ? f.importPath : null) === p.importPath
	);
}

function assess(
	p: Claim,
	span: Span,
	packageName: string,
	version: string,
	lines: string[],
	policy: Policy,
	diagnostics?: Map<Claim, string>,
	scoped?: ReturnType<typeof behaviorScope>,
): Change | undefined {
	const { changeType, exportName, importPath, releaseId } = p;
	const { text, line, column } = span;
	// All strong evidence still comes from the existing export-to-entry binder.
	if (changeType === "removal" || changeType === "deprecation") {
		const explicit = anchor(p, span, packageName, version) ?? upstreamNotice(p, span, packageName, lines);
		if (explicit) return explicit;
	}
	if (
		importPath !== null ||
		(exportName !== null && (exportName === "default" || !lookup.check({ packageName, exportName })))
	)
		return;
	const visible = readable(text);
	const prose = mask(visible);
	if (excluded.test(prose) || negated.test(prose)) {
		diagnostics?.set(p, "excluded_or_negated");
		return;
	}
	const origin = { releaseId, sourceLocation: { line, column }, evidenceSnippet: text };
	if (changeType === "planned_removal") {
		if (
			!/\b(?:next (?:major|release)|will|scheduled|planned)\b/i.test(prose) ||
			!/\b(?:removal|remove[ds]?|drop(?:s|ped)?)\b/i.test(prose) ||
			!exportName ||
			!removalSubject(visible, exportName)
		)
			return;
		return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	}
	if (prospective.test(prose)) {
		diagnostics?.set(p, "prospective_change");
		return;
	}
	if (changeType === "deprecation" && exportName && deprecatedCall(visible, exportName))
		return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
	if (changeType === "behavior") {
		if (!observable(visible, prose, version, policy)) {
			// A scope prefix can describe an operation without identifying any exported function.
			// Never use this diagnostic alone to promote a label, a bare word or a missing name.
			const capture =
				policy === "clauses-10" && !maintenance(prose, policy) ? captureSubject(span, lines) : undefined;
			if (capture) {
				if (capture.kind === "call" && exportName === capture.name)
					return {
						...origin,
						changeType,
						exportName,
						evidenceLevel: "symbol_only",
						reason: "missing_import_path",
					};
				diagnostics?.set(p, "unbound_behavior_subject");
				return;
			}
			diagnostics?.set(p, maintenance(prose, policy) ? "maintenance_filter" : "no_observable_effect");
			return;
		}
		// An unnamed notice cannot stand in for a change to an explicitly named error class.
		if (!exportName && /\b(?:throws?|extends?)\s+`[A-Z][\w$]*`/.test(visible)) return;
		if (exportName) {
			if (
				!(scoped?.coordinated.has(span) && shippedStatement(span, lines, policy)) &&
				!behaviorSubject(visible, exportName, scoped ? "bound" : "legacy") &&
				!upstreamNotice(p, span, packageName, lines) &&
				!(policy === "clauses-9" && validationTarget(span, lines, policy) === exportName)
			) {
				diagnostics?.set(p, "unbound_behavior_subject");
				return;
			}
			return { ...origin, changeType, exportName, evidenceLevel: "symbol_only", reason: "missing_import_path" };
		}
	} else if (exportName) return;
	else if (changeType === "breaking") {
		if (!requirement(visible, prose, lines)) {
			diagnostics?.set(p, "no_breaking_requirement");
			return;
		}
	} else if (changeType === "removal") {
		// A feature can disappear without identifying a JavaScript export.
		if (
			!/^(?:we )?(?:remove[ds]?|drop(?:ped|s)?)\b/i.test(prose) ||
			!/\b(?:endpoints?|interpolation|features?|options?|parameters?|flags?|commands?|routes?)\b/i.test(prose)
		) {
			if (policy === "clauses-10") diagnostics?.set(p, "no_public_removal");
			return;
		}
	} else return;
	return { ...origin, changeType, evidenceLevel: "insufficient", reason: "missing_export_name" };
}

// Strip machine metadata before looking for an action or its object. Keep the original quote for reporting.
function readable(text: string) {
	return text
		.replace(/\[([^[\]]*)\]\([^)]*\)/g, "$1")
		.replace(/https?:\/\/\S+|(?:by |thanks )?@[\w-]+\b|\\?#\d+|\b[0-9a-f]{7,40}\b|&nbsp;/gi, " ")
		.replace(/(?<![\w$])\(\s*\)|(?<!\w)`\s*`(?!\w)|\*\*/g, " ")
		.replace(/\s+/g, " ")
		.replace(/^[\s:!()-]+/, "")
		.trim();
}

function mask(visible: string) {
	return visible.replace(/`[^`]*`|"[^"]*"|(?<!\w)'[^']*'/g, " _ ");
}

const excluded =
	/\b(?:alleged|suppose|imagine|hypothetical|examples?|documentation|roadmap|proposed|unreleased|instructions?|please|readme|typos?|benchmark|performance|changelog|tests?|explain|attempt to)\b|\?\s*$/i;
const prospective =
	/\b(?:future|unreleased|plans?|planned|will|planning|next release|upcoming|might|proposal|considering|(?:may|could|should) (?:fix|change|remove|drop|deprecate|improve)|perhaps|hope to)\b/i;
const negated =
	/\b(?:unchanged|no changes?|not (?:true|fixed|changed|deprecated|removed|required|enforced)|(?:no|never|not|without) (?:actually )?(?:fix\w*|chang\w*|remov\w*|drop\w*|deprecat\w*|requir\w*|declar\w*|plan\w*)|no longer required|still supported|has not been|would|not going to|not (?:yet |actually )?(?:been |be )?(?:fixed|resolved|corrected|addressed)|if approved|if accepted)\b|n['’]t (?:fix|change|remove|require|drop)\b/i;

// Treat the model's label as a hypothesis. Require a substantive object and either a repair,
// an observable operation or a concrete outcome under a condition. No fixed word order is required.
function supportedBehavior(text: string, version: string, policy: Policy) {
	const visible = readable(text);
	const prose = mask(visible);
	return (
		!excluded.test(prose) &&
		!negated.test(prose) &&
		!prospective.test(prose) &&
		observable(visible, prose, version, policy)
	);
}

function observable(visible: string, prose: string, version: string, policy: Policy) {
	// An adjective in the object ("escaped tokens") cannot bypass the capture predicate's scope checks.
	if (policy === "clauses-10" && /\b(?:fully|correctly) captures?\b/i.test(prose)) return false;
	// A denial of the repair differs from the faulty behavior in "fixed X not returning Y".
	if (
		/^(?:if|unless)\s|\b(?:we|this (?:release|patch|update)) (?:did not|didn['’]t|cannot|may|might|could|will not|won['’]t)\b/i.test(
			prose,
		)
	)
		return false;
	const subject = /^(?:(?:in|with|as of|since) )?(?:(?:version|release) v?|v)(\d+(?:\.\d+){0,2})\b/i.exec(prose);
	if (subject && version !== subject[1] && !version.startsWith(`${subject[1]}.`)) return false;
	const payload = visible
		.replace(/^fix\([^()]+\):\s*/i, "")
		.replace(/^(?:[\w-]+:|\[[^\]]+\])\s*/i, "")
		.replace(
			/\b(?:the|to|for|an?|of|in|and|on|with|fix(?:ed|es)?|bug|issues?|problems?|regressions?|errors?|hot|this|release|minor|several|it|that|some|various|miscellaneous|closes?|refs?|upstream|when|if|needed|necessary|changes?|conditions?|we|have|has|been|now|was|were|made|case|cases|happen\w*|here|there|by|thanks|details|more|internal|other|related)\b/gi,
			" ",
		);
	if (!/[a-z]{2}/i.test(payload)) return false;
	if (/\b(?:revert(?:s|ed)?|roll(?:ed)? back)\s+(?:a |the |this )?(?:fix|repair|patch)\b/i.test(prose)) return false;
	const repair = /\b(?:fix(?:es|ed)?|correct(?:ed|s)?|repair(?:ed|s)?|revert(?:ed|s)?)\b/i.test(prose);
	const defect =
		/\b(?:crash\w*|errors?|invalid|incorrect\w*|broken|fails?|failed|regressions?|warnings?|hangs?|exceptions?|bug|wrong|conflicts?|pollution|false (?:positives?|negatives?))\b/i.test(
			prose,
		);
	const condition =
		/\b(?:when|while|after|before|during|once|unless|if|where|against|because|due to|so that|twice|again|on|with|without|under|via|from|at|inside)\b/i.test(
			prose,
		);
	const outcome =
		/\b(?:now|no longer|rather than|instead of|defaults? to|previously|always|again|do not|don['’]t|never|properly|precedence|since)\b/i.test(
			prose,
		);
	if (maintenance(prose, policy)) return false;
	// An addition may still describe a new diagnostic, a safety check or a restored capability.
	if (
		/\b(?:add(?:s|ed|ing)?|introduc(?:es?|ed)|support(?:s|ed)?|allow(?:s|ed)?)\b/i.test(prose) &&
		!defect &&
		!/\b(?:validation|hardening|no longer|supported since|allow\w* .+ (?:after|before|when))\b/i.test(prose)
	)
		return false;
	if (/\bhardening\b/i.test(prose) && !condition) return false;
	if (/\b(?:docs?|broken links?|dead links?)\b/i.test(prose) && !/\berror messages?\b/i.test(prose)) return false;
	if (
		/\b(?:revert\w*|regression)\b/i.test(prose) &&
		!/\b(?:when|where|prevented|caused|incorrect|handle|introduced)\b/i.test(prose)
	)
		return false;

	// Specific transformations have their own effect. Generic state changes also need a trigger or consequence.
	const effect =
		/\b(?:preserv\w*|prevent\w*|protect\w*|sanitiz\w*|validat\w*|reject\w*|ignore[ds]?|normaliz\w*|escap\w*|classif\w*|comput\w*|schedul\w*|wrap\w*|forward\w*|restor\w*|differentiat\w*|generat\w*|respect\w*|lift\w*|warnings?|error (?:code|messages?)|hardening)\b/i.test(
			prose,
		);
	const operation =
		/\b(?:keeps?|avoid\w*|harden\w*|throw\w*|returns?|resolv\w*|render\w*|detect\w*|flush\w*|check\w*|reconnect\w*|rejoin\w*|refresh\w*|recomput\w*|recalculat\w*|reset\w*|handl(?:e[ds]?|ing)|disable[ds]?|cancel\w*|isolat\w*|sends?|requests?|loads?|update[ds]?(?=\s+\S)|replace[ds]?|sets?|reads?|writes?|subscrib\w*|chang(?:e[ds]?|ing))\b/i.test(
			prose,
		);
	const changed = /\b(?:logs?|makes?|works?|stripped|serv\w*|skip|confuse|supported|waits?|uses?|stops?)\b/i.test(
		prose,
	);
	return (
		repair ||
		effect ||
		(operation && (condition || defect || outcome)) ||
		(outcome && (condition || defect || changed)) ||
		// A correction from one compatibility floor to another is observable even without a verb.
		(/\b(?:minimum|lowest|required)\b/i.test(prose) && /\d[\d.]*,?\s+not\s+v?\d/i.test(prose))
	);
}

function maintenance(prose: string, policy: Policy) {
	// A version component can be the data being transformed. Retain all other maintenance vetoes.
	if (
		policy !== "clauses-8" &&
		!/\b(?:not|never|without|no|unless|if|except|only|revert\w*|cancel\w*|withdrawn|pipeline|tooling|scripts?|packaging)\b|n['’]t\b/i.test(
			prose,
		)
	)
		prose = prose.replace(
			/^((?:we )?(?:(?:preserv|normaliz|validat|escap)e[ds]?|reject(?:ed|s)?) (?:the )?(?:[\w-]+ and )?)build (?=(?:metadata|parts?|components?|identifiers?) (?:of|in|from) (?:the |a |an )?(?:semantic )?versions?\b)/i,
			"$1",
		);
	return (
		/\b(?:build(?:ing)?|install script|dependency|ci|deps|type (?:hints?|overloads?)|types of|version sync|exports map|new (?:options?|features?)|now possible|can now|in the future|refactor\w*)\b/i.test(
			prose,
		) ||
		/\b(?:var|const|let) instead of\b/i.test(prose) ||
		/^replace [\w.-]+ with [\w.-]+[.]?$/i.test(prose) ||
		(/\bsupport\b/i.test(prose) && !/\b(?:no longer|fail\w*|broken|error)\b/i.test(prose))
	);
}

// Match the complete statement, not an arbitrary "to" before a call. Only known attribution
// wrappers are disposable. A link label, caller, member or subsequent clause cannot supply a target.
function validationTarget(span: Span, lines: string[], policy: Policy) {
	if (span.text !== span.quote) return;
	const statement = stripAttribution(span.text);
	const match = /^(?:we )?add(?:ed|s)? (?:[a-z][\w-]* ){0,3}validation to `([a-z_$][\w$]*)\(\)`\.?$/i.exec(statement);
	if (
		!match ||
		/\b(?:not|never|no|optional|mock|example|test|internal|private|method|callback|sample|only|simulated|fake|experimental|disabled|new feature|documentation)\b/i.test(
			statement.slice(0, statement.indexOf("`")),
		)
	)
		return;
	return shippedStatement(span, lines, policy) ? match[1] : undefined;
}

// A concrete data operation is distinct from a scope label. Only an explicit call binds a subject.
function captureSubject(span: Span, lines: string[]) {
	if (span.text !== span.quote) return;
	const statement = stripAttribution(span.text);
	const result =
		/^(?:`([a-z_$][\w$]*)\(\)` (?:now )?(?:fully|correctly) captures|[a-z_$][\w$-]*: (?:fully|correctly) capture) (?:the )?(?:[a-z][\w-]* ){0,2}(?:identifiers?|tokens?|fields?|values?|suffixes|suffix|prefixes|prefix)\.?$/i.exec(
			statement,
		);
	if (
		!result ||
		/\b(?:not|no|never|without|only|internal|private|samples?|mocks?|tests?|examples?|logs?|debug|metrics|telemetry|optional|simulated|fake|experimental|disabled)\b/i.test(
			statement,
		) ||
		!shippedStatement(span, lines, "clauses-10")
	)
		return;
	return result[1] ? { kind: "call" as const, name: result[1] } : { kind: "scope" as const };
}

function stripAttribution(text: string) {
	return text
		.replace(/^(?:\[(?:`[a-f0-9]{7,40}`|#\d+)\]\(https?:\/\/[^\s()]+\)\s+){1,3}/i, "")
		.replace(/(?:\s+\((?:#\d+|@[\w-]+(?:, @?[\w-]+)*)\)){1,2}\.?$/, "");
}

// Additional vetoes for new C10 evidence. Leave the archived C9 grammar intact.
function shippedStatement(span: Span, lines: string[], policy: Policy) {
	const uncertain =
		/\b(?:pending|revert\w*|deferred|drafts?|todo|abandoned|withdrawn|cancel\w*|unshipped|proposed|hypothetical|conditional|unfinished|incomplete|stub|placeholder|opt-in|tests?|fixtures?|mocks?|samples?|examples?|docs?|future|private|internal|experimental|disabled|rejected|without|unless|never|except|only)\b/i;
	if (policy === "clauses-10" && uncertain.test(mask(stripAttribution(span.text)))) return false;
	// Check every ancestor heading, including a maintenance section containing a nested fixes list.
	let depth = 7;
	for (let j = span.line - 2; j >= 0; j--) {
		const header = /^ {0,3}(#{1,6})\s+(.+)$/.exec(lines[j]);
		if (!header || header[1].length >= depth) continue;
		depth = header[1].length;
		const title = header[2].replace(/\]\([^)]*\)/g, "]");
		if (
			/\b(?:internal|private|chores?|dependencies|maintenance|benchmarks?|tooling|build|ci|methods?|callbacks?)\b/i.test(
				title,
			) ||
			(policy === "clauses-10" && uncertain.test(title))
		)
			return;
	}
	// A continuation can restrict the change to a test or withdraw it altogether.
	let i = span.line;
	while (i < lines.length && !lines[i].trim()) i++;
	if (
		i < lines.length &&
		(!/^(?:#{1,6}|[-*+]|\d+\.)\s/.test(lines[i]) ||
			/\b(?:reverted|withdrawn|cancelled|not shipped)\b/i.test(lines[i]))
	)
		return;
	return true;
}

function behaviorSubject(visible: string, name: string, mode: "bound" | "legacy") {
	const code = visible.matchAll(/`([a-z_$][\w$]*)(\([^)]*\))?`/gi);
	for (const token of code) {
		if (token[1] !== name) continue;
		const before = visible.slice(0, token.index);
		const after = visible.slice(token.index + token[0].length);
		if (mode === "bound" && /\bfrom\s*$/i.test(before)) continue;
		if (
			/\b(?:option|argument|attribute|property|prop|field|method|key|flag|parameter)\s*$/i.test(before) ||
			/^\s*(?:option|argument|attribute|property|prop|field|method|key|flag|parameter)\b/i.test(after)
		)
			continue;
		if (
			(token[2] && /\b(?:in|under|inside|within|from)\s*$/i.test(before)) ||
			/^(?:fix(?:es|ed)?[ :]*)?$/i.test(before.trim()) ||
			/\b(?:function|export|class|hook|component)\s*$/i.test(before) ||
			(/^(?:[A-Z]|use[A-Z])/.test(name) && /^\s*(?:also )?[a-z]+s?\b/.test(after) && /\band\b/i.test(before))
		)
			return true;
	}
	for (const m of visible.matchAll(/(?<![\w$.`])([\w$]+)\(\)/g)) {
		if (m[1] === name && (!m.index || /\b(?:in|under|inside|within|fix)\s+$/i.test(visible.slice(0, m.index))))
			return true;
	}
	if (!/^(?:[A-Z][\w$]*[A-Z]|use[A-Z])/.test(name)) return false;
	return Array.from(visible.matchAll(/(?<![\w$.])([\w$]+)\b/g)).some(
		(m) => m[1] === name && /\b(?:fix|on|to|in|for|of|with)[: ]+$/i.test(visible.slice(0, m.index)),
	);
}

function requirement(visible: string, prose: string, lines: string[]) {
	if (
		/\b(?:optional|ci|devdependencies|not|never|unsupported by|sync|unchanged|if|could|should|no longer required)\b/i.test(
			visible,
		)
	)
		return false;
	if (/\bpeer ?dependenc(?:y|ies)\b/i.test(visible)) return /\b(?:require[ds]?|adds?|added|must)\b/i.test(prose);
	if (/\b(?:esm[- ]only|pure esm|only (?:ships? |supports? )?esm)\b/i.test(prose)) return true;
	if (!/\b(?:node|runtime|engines?)\b/i.test(visible) || !/\d/.test(visible)) return false;
	if (
		lines.some(
			(l) =>
				/\b(?:node|runtime|engine)\b/i.test(l) &&
				/\b(?:not required|still supports?|not enforced|no longer required)\b/i.test(l),
		)
	)
		return false;
	return (
		/\b(?:requires?|required|minimum|drop(?:s|ped)? support|no longer supports?|ends? support|unsupported)\b/i.test(
			prose,
		) ||
		(/\b(?:engine[s]?|package\.json)\b/i.test(visible) && />=\s*v?\d/.test(visible))
	);
}

// Bind the whole subject list before deciding between a current deprecation and a future removal.
// A mention in a migration hint or argument list cannot borrow the predicate.
function callSubject(text: string, name: string) {
	const list = /^((?:`[\w$]+\([^()`]*\)`(?:, | and )?)+)\s+(.+)$/i.exec(text);
	if (list?.[1].includes(`\`${name}(`)) return list[2];
}

function deprecatedCall(text: string, name: string) {
	const predicate = callSubject(text, name);
	return (
		predicate &&
		/^(?:still (?:works?|runs?|functions?) (?:but|and) )?(?:are|is|were|was|have been|has been) (?:now )?deprecated\b/i.test(
			predicate,
		)
	);
}

function removalSubject(text: string, name: string) {
	if (/\b(?:not|never|if|might|may|could|proposal|proposed|except|cancelled)\b|n['’]t\b/i.test(mask(text)))
		return false;
	const target = /\b(?:removal of|remove|drop) (?:the )?(?:(?:export|function|symbol) )?`([\w$]+)(?:\(\))?`/i.exec(
		text,
	);
	if (target)
		return (
			target[1] === name &&
			!/^\s*(?:option|property|field|method|argument|parameter|key|flag|attribute|prop)\b/i.test(
				text.slice(target.index + target[0].length),
			)
		);
	const subject = /^(?:the (?:function|export) )?`([\w$]+)`\s+(.+)$/i.exec(text);
	const predicate = subject?.[1] === name ? subject[2] : callSubject(text, name);
	return (
		predicate &&
		/^(?:will be (?:removed|dropped)|(?:is|are) scheduled for removal|(?:is|are) deprecated,? to be removed)\b/i.test(
			predicate,
		)
	);
}
