// Additional proofs for unnamed release actions. Never infer a symbol, module entry or client impact.
import type { scopeOf } from "./release-facts.ts";

type Span = ReturnType<typeof scopeOf>["clauses"][number];
type Section = "repair" | "breaking" | "other";
type Effect = { type: "behavior" | "breaking"; basis: string };

/** A shipped breaking change can have a limited impact under an existing runtime constraint. */
export function qualifiedBreak(head: Span, tail: Span, lines: string[]) {
	if (head.text !== head.quote || tail.text !== tail.quote || !sectionAt(lines, head.line)) return false;
	// A third line indented under the original bullet can narrow the condition again.
	if (!complete(tail, lines, head.line) || lines[head.line].trim() !== tail.text) return false;
	if (maintenance.test(tail.text) || hypothetical.test(tail.text)) return false;
	// Neither a vague headline nor the condition itself supplies a change. Parse the concession
	// separately so "should not affect" cannot turn a proposal into a shipped transition.
	const concession =
		/,? (?:but|though|although) (?:it |this )?(?:should|does|will) not (?:affect|impact|break) (?:anything|users|clients|applications|consumers|existing installations)$/i.exec(
			head.text,
		);
	if (!concession) return false;
	const main = head.text.slice(0, concession.index);
	const action = main
		.replace(/^(?:\*\*)?breaking change:(?:\*\*)? /i, "")
		.replace(/,? (?:which is|and is|is) (?:a )?breaking change$/i, "");
	if (action === main || hypothetical.test(action) || maintenance.test(action) || retained.test(action)) return false;
	if (/^(?:(?:in|with|since|as of) )?(?:(?:version|release) v?|v)\d/i.test(action)) return false;
	const transition =
		/^(?:(?:[\w.-]+|"[\w.-]+"|'[\w.-]+'|`[\w.-]+`) ){1,6}(?:is now|has changed to|changed to|now defaults to|changed from ([\w.-]+) to) (["`']?)([\w.-]+)\2$/i.exec(
			action,
		);
	if (
		!transition ||
		transition[1]?.toLowerCase() === transition[3].toLowerCase() ||
		/\b(?:no|if|before|old|previous|previously|maybe|expected|requested|suggested|example|optional|recommended|simulated|only|will|might|either|formerly|instead|same|unchanged|unknown|pending|unavailable|tbd|from version)\b/i.test(
			action,
		)
	)
		return false;
	if (
		!/^(?:as long as|provided(?: that)?|if|when) (?:the (?:required|supported|minimum) [\w.+-]+ (?:version|runtime) is (?:used|installed)|(?:you (?:use|run)|using|running) (?:the )?(?:(?:required|supported) )?[\w.+-]+(?: version)?) \(?v?\d+(?:\.\d+){0,2}(?:\+| or (?:higher|newer|later)| and (?:above|later))\)?\.?$/i.test(
			tail.text,
		)
	)
		return false;
	if (tail.text.includes("(") !== tail.text.includes(")")) return false;
	return !lines.some((line) =>
		/\b(?:no breaking changes?|not a breaking change|backwards? compatible|withdrawn|roll(?:ed)? back|reverted|cancell?ed|unshipped|not shipped|did not ship|not implemented|(?:never|not) released|(?:this|that|it|the above)\b.{0,32}\b(?:incorrect|not true|only (?:for|in)|an example|hypothetical))\b/i.test(
			line,
		),
	);
}

// "Add X to peer dependencies" does not say whether X is mandatory. Require the
// obligation to govern this package, not a word in an unrelated clause or code sample.
const peer = /\bpeer[ -]?dependenc(?:y|ies)\b/i;
const dependency = "(?:`(?:@[\\w.-]+/)?[\\w.-]+`|(?:@[\\w.-]+/)?[\\w.-]+)(?: v?\\d+(?:\\.\\d+){0,2})?";
const obligation = new RegExp(
	"^(?:" +
		dependency +
		" is (?:now )?required as (?:a )?" +
		"|(?:(?:now )?requires?|(?:users|consumers|clients|you) must install) " +
		dependency +
		" as (?:a )?" +
		"|add(?:s|ed)? " +
		dependency +
		" as (?:a )?required " +
		")peer ?dependency$",
	"i",
);

/** Veto a peer claim before any existing clause, repair verb or additional grammar can authorize it. */
export function unconfirmedPeer(span: Span, lines: string[]) {
	if (!peer.test(span.quote)) return false;
	const text = statement(span.quote);
	if (!text || !sectionAt(lines, span.line) || !complete(span, lines) || !obligation.test(text)) return true;
	return lines.some(
		(s, i) =>
			/\b(?:withdrawn|reverted|not shipped|no breaking changes?|rolled back)\b/i.test(s) ||
			(i === span.line && /\b(?:this|it|that)\b.*\b(?:optional|not required|not mandatory)\b/i.test(s)) ||
			((peer.test(s) || /\bpeer\b/i.test(s)) &&
				/\b(?:optional|recommended|unchanged|not required|not mandatory|no longer required)\b/i.test(s)),
	);
}

/** An explicit repair can describe the intended result or mention a literal identifier in its object. */
export function assertedRepair(span: Span, lines: string[]) {
	const text = statement(span.quote);
	return (
		text !== undefined &&
		/^(?:fix(?:ed|es)?|correct(?:ed|s)?|repair(?:ed|s)?)(?:\([\w-]+\))?[: ]+\S/i.test(text) &&
		!/\b(?:should (?:fix|resolve|change)|not fixed|not implemented|planned|withdrawn|reverted|proposal|todo)\b/i.test(
			text,
		) &&
		!!sectionAt(lines, span.line) &&
		complete(span, lines)
	);
}

/** Require a complete operation and its effect or an explicit compatibility restriction in the same source. */
export function classifyEffect(
	span: Span,
	lines: string[],
	revision: "clauses-11" | "clauses-12" | "clauses-13",
): Effect | undefined {
	const section = sectionAt(lines, span.line);
	if (!section || !complete(span, lines)) return;
	const text = statement(span.text);
	if (!text) return;
	// Check the unsplit source too. A usable sentence cannot escape a plan, retraction or caveat.
	const whole = span.text === span.quote ? text : statement(span.quote);
	if (
		!whole ||
		/^(?:no (?!longer\b)|(?:do |did )?not |if |unless |suppose |imagine |(?:the )?(?:old|previous|prior) (?:version|release)\b)/i.test(
			whole,
		) ||
		/^(?:[\w-]+: )?(?:add(?:ed)?|introduce[ds]?|new)\b/i.test(whole) ||
		/^(?:[\w-]+: )?(?:before|original|formerly|requests?|suggestions?|questions?|roadmap|to-?do|ideas?|rejected|deferred|plans?|wish(?:list)?|proposal|draft|pending|workaround|note|sample|mock|illustration):/i.test(
			whole,
		) ||
		retained.test(whole) ||
		hypothetical.test(whole.replace(/\bdraft-\d+\b/gi, "standard")) ||
		maintenance.test(whole.replace(/\((?:skipped|disabled|suppressed) (?:in|on) [\w -]+\)/gi, ""))
	)
		return;
	if (/\bwill\b/i.test(whole) && !currentConsequence(whole)) return;
	// A modifier of the resources is not evidence that the modifier names a public export.
	if (
		revision === "clauses-13" &&
		span.text === span.quote &&
		!/\b(?:might|please|optional|testing|mocks?|fixtures?|simulated|disabled|deferred|someday|debugging|profiling)\b/i.test(
			whole,
		) &&
		/^clean[- ]?up of (?:[\w-]+ ){0,2}(?:timers?|sockets?|streams?|listeners?|buffers?|connections?) (?:on (?:error|failure|timeout|disconnect)|when (?:an? )?(?:error|failure|timeout) occurs(?: during (?:[\w-]+ ){0,2}[\w-]+)?)$/i.test(
			whole,
		)
	)
		return { type: "behavior", basis: "conditional_cleanup" };
	if (
		/\b(?:might|please)\b/i.test(whole) &&
		!/^(?:[\w$.]+ might be (?:blocked|lost|ignored|skipped) by |[\w@/.-]+ now (?:needs?|requires?) )/i.test(whole)
	)
		return;
	const breaking = restriction(text, section, whole);
	if (
		breaking &&
		!lines.some(
			(line) =>
				retained.test(line) ||
				/\b(?:still supports?|not required|optional requirement|backwards? compatible|no breaking changes?|remains? compatible)\b/i.test(
					line,
				),
		)
	)
		return { type: "breaking", basis: breaking };
	// HTML entities have semicolons that the legacy sentence splitter treats as punctuation.
	const effectText =
		span.quote.startsWith(span.text) && /&(?:quot|nbsp);/i.test(span.text) && !/[.;]\s/.test(whole) ? whole : text;
	const action = operation(effectText, section);
	if (action) return { type: "behavior", basis: action };
}

/** Keep maintenance-only statements out even when the legacy rules find an isolated repair verb. */
export function unsupportedWork(quote: string) {
	// Unrecognized links cannot supply positive evidence, but must not hide a maintenance veto.
	const text = statement(quote) ?? quote;
	// Quoting a diagnostic does not show it was emitted. Keep quoted values in actual transformations.
	if (
		/^(?:[\w-]+ ){1,5}(?:reads?|says?|quotes?|mentions?|contains? the words?)\s+["'‘“`][^"'’”`]+\s[^"'’”`]+["'’”`](?: in [\w-]+)?$/i.test(
			text,
		)
	)
		return true;
	if (/^(?:read|write|parse|pass|convert|send|return|emit) [\w -]+ as (?:before|usual|previously|normal)$/i.test(text))
		return true;
	const flat = text.replace(/^(?:small |minor )?(?:release to )?fix(?:ed|es)?(?:\([^()]*\))?[: ]+\s*/i, "");
	if (
		/^(?:remove|drop|replace) [\w -]+ (?:hints?|annotations?|pragmas?)\b[^.;]* (?:when|while|during) (?:creating|allocating|initializing|compiling|building) [\w -]+$/i.test(
			flat,
		)
	)
		return true;
	// Do not discard an explicit consumer-visible error, condition or change to a public contract.
	if (
		/\b(?:public|when|while|crash\w*|breaks?|throws?|failed?|causes?|required|returns?|missing|instead returns?|now accepts?|incorrect output)\b/i.test(
			flat,
		)
	)
		return false;
	// Packaging optimizations, vague scope expansions and warnings about older releases need an actual effect.
	if (
		/\b(?:bundlers?|tree[- ]shaking|tree[- ]shaken|minifiers?|compiler annotations?|build annotations?)\b/i.test(
			flat,
		) ||
		/\b(?:prevent|add|remove|strip|move) \/\*[^*]+\*\/ (?:annotation|pragma)\b/i.test(flat) ||
		/^(?:handl(?:e|ing)|support|cover|allow|pars(?:e|ing)|read(?:ing)?|writ(?:e|ing)) (?:more|additional|extra) (?:cases|scenarios|situations)\b/i.test(
			flat,
		) ||
		/^(?:do not|don['’]t|avoid) (?:use|install|deploy|using|installing) (?:version )?v?\d+\.\d+/i.test(flat)
	)
		return true;
	return (
		/^(?:(?:incorrect|wrong|broken|invalid) )?(?:(?:typescript|type|ts) )?(?:typings?|definitions?|distribution structure|packaging|build artifacts?)\b/i.test(
			flat,
		) ||
		/^(?:replace|swap|switch)\b.*\binternal\b.*\b(?:with|for|to)\b/i.test(flat) ||
		/^(?:use|switch to) `[^`]+` instead of `[^`]+`$/i.test(flat) ||
		/\b(?:same (?:behavior|behaviour|output) as before|(?:no|without) (?:observable |external )?behaviou?r changes?|issue with (?:an? )?(?:unassigned|unused|undeclared) variable)\b/i.test(
			flat,
		)
	);
}

// Parse visible headings only. A nested fixes list cannot cancel an enclosing excluded section.
function sectionAt(lines: string[], line: number): Section | undefined {
	let section: Section = "other";
	let depth = 7;
	let inList = true;
	let indent = lines[line - 1].search(/\S/);
	for (let i = line - 2; i >= 0; i--) {
		const raw = lines[i].trimEnd();
		const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(raw);
		// An indented item inherits restrictions from its enclosing list, not a sibling.
		if (heading) indent = 0;
		if (indent > 0 && raw && raw.search(/\S/) < indent) {
			if (blockedSection.test(raw) || hypothetical.test(raw) || retained.test(raw)) return;
			indent = raw.search(/\S/);
		}
		if (!heading) {
			if (!raw || /^ {0,3}(?:[-+*]|\d+\.)\s/.test(raw)) continue;
			if (!inList) continue;
			inList = false;
			if (!/^[a-z][a-z -]{1,40}:$/i.test(raw)) continue;
		}
		const level = heading?.[1].length ?? 6;
		if (level >= depth) continue;
		const title = (heading?.[2] ?? raw)
			.replace(/\]\([^)]*\)/g, "]")
			.replace(/&nbsp;|[^\w -]+/gu, " ")
			.trim();
		if (blockedSection.test(title)) return;
		if (depth === 7) {
			if (/^(?:bug ?fix(?:es)?|fixed|fixes|resolved issues)$/i.test(title)) section = "repair";
			if (/^breaking(?: changes?)?$/i.test(title)) section = "breaking";
		}
		depth = level;
		inList = false;
	}
	return section;
}

function complete(span: Span, lines: string[], anchorLine = span.line) {
	if (span.quote.length > 1200 || /^(?:>|[`~]{3})|[?]|~~|<(?:del|s|strike|blockquote)\b/i.test(span.quote))
		return false;
	let i = span.line;
	while (i < lines.length && !lines[i].trim()) i++;
	const next = lines[i];
	if (!next || /^(?:---+|\*\*Full changelog:?\*\*:? https?:\/\/\S+)\s*$/i.test(next)) return true;
	// A commit-only continuation does not narrow the statement. Ignore it, but still check what follows.
	if (/^\s*\(\[`?[a-f\d]{7,40}`?\]\(https?:\/\/[^\s()]+\)\)\s*$/i.test(next)) {
		i++;
		while (i < lines.length && !lines[i].trim()) i++;
		if (!lines[i]) return true;
	}
	const sibling = /^( {0,3})(?:#{1,6}|[-*+]|\d+\.)\s/.exec(lines[i]);
	if (!sibling || sibling[1].length > lines[anchorLine - 1].search(/\S/)) return false;
	return (
		!retained.test(lines[i]) &&
		!/\b(?:reverted|withdrawn|cancell?ed|not shipped|only in tests|not implemented)\b/i.test(lines[i])
	);
}

// Drop only conventional credits, issue links and commit labels. Unrecognized link text cannot provide a predicate.
function statement(raw: string) {
	const text = raw
		.replace(/&nbsp;/gi, " ")
		.replace(/&quot;/gi, '"')
		.replace(
			/(?:\s+-)?\s+by @[\w-]+(?: and @[\w-]+)* in https?:\/\/\S+(?: \[<samp>\([a-f\d]{5,40}\)<\/samp>\]\(https?:\/\/[^\s()]+\))?$/i,
			"",
		)
		.replace(
			/\[(?:[^\]]*\b)?(?:migration guide|migration notes|upgrade guide)\]\(https?:\/\/[^\s()]+\)/gi,
			"migration guide",
		)
		.replace(/\[(?:`?[a-f0-9]{5,40}`?|#\d+|@[\w-]+)\]\(https?:\/\/[^\s()]+\)/gi, " ")
		.replace(/\bThanks\s+!\s*-\s*/gi, "")
		.replace(/,\s*(?:closes|fixes|refs?)\s*$/i, "")
		.replace(/\s+\((?:#\d+(?:, #\d+)*|\s*)\)/g, " ")
		.replace(/(?:\s+-)?\s+#\d+\.?$/, "")
		.replace(/\s+[a-f\d]{7,40}$/i, "")
		.replace(/\*\*/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[.]$/, "");
	if (/https?:\/\/|\]\(|<[^>]*>|^>|^"[^"]+"$|^'[^']+'$|^`[^`]+`$/i.test(text)) return;
	return text;
}

const blockedSection =
	/\b(?:planned|plans?|suggestions?|questions?|proposals?|not shipped|experimental|unreleased|future|draft|to-?do|rejected|withdrawn|cancelled|roadmap|deferred|ideas?|examples?|tests?|testing|docs?|documentation|benchmarks?|internal|private|build|ci|tooling|maintenance|chores?|refactor\w*|dependencies|revert\w*|known issues?|workarounds?|non[- ]breaking)\b/i;
const retained =
	/\b(?:roll(?:ed|ing|s)? back|backed out|(?:still|remains?|continues? to be) (?:fully )?(?:supported|available|unchanged)|(?:no|without) (?:external )?(?:behavior|behaviour|compatibility) changes?|did not ship|not implemented|not released)\b/i;
const hypothetical =
	/\b(?:may|could|would|should|if approved|if accepted|unless|pending|unreleased|future|upcoming|next (?:release|version|major)|plans?|planned|planning|propos\w*|hope|intend\w*|consider\w*|expected|hypothetical|attempt\w*|simulate\w*|example\w*|withdraw\w*|cancell?ed|revert\w*|unchanged|never|no changes?|not(?! (?:truthy|empty|null|present|found)\b)|without|imagine|suppose|draft|mock|perhaps|speculative|previously planned|not yet|unimplemented|wish|todo|unshipped|experimental)\b|n['’]t\b/i;
const maintenance =
	/\b(?:tests?(?! (?:entry|option|input|results?|reports?)\b)|benchmarks?|docs?|documentation|readme|changelog|typos?|internal|private|performance|optimiz\w*|refactor\w*|devdependencies|tooling|pipeline|ci|install scripts?)\b/i;

function currentConsequence(text: string) {
	const remainder = text
		.replace(/\bwill now (?=(?:throw|warn|emit|report|return|reject)\b)/gi, "")
		.replace(/\bnow (?:uses?|requires?) [^.;]+(?:which means|so that) [^.;]+ will only work with\b/i, "")
		.replace(/\bwhen set to `[^`]+`(?: \(the default\))?, (?:output|results?|files?) will (?:remain|be)\b/gi, "");
	return !/\bwill\b/i.test(remainder);
}

function restriction(text: string, section: Section, whole: string) {
	// Match the whole line so that a qualification about older installations cannot be discarded.
	const requirement = whole.replace(
		/\. for (?:older|previous) versions, (?:please )?(?:keep using|stay on|use) version `?v?\d+(?:\.\d+){0,2}`?$/i,
		"",
	);
	if (/^(?:[\w@/.-]+ )?now (?:needs?|requires?) node(?:\.js)?\s*>=\s*v?\d+(?:\.\d+){0,2}$/i.test(requirement))
		return "runtime_floor";
	if (
		/\b(?:optional|suggest\w*|recommended|still|unchanged|not|unless|except|if (?!you rely)|deprecated)\b/i.test(text)
	)
		return;
	const explicit = /^breaking change:\s*/i.test(text);
	const value = text.replace(/^breaking change:\s*/i, "");
	if (section === "breaking" || explicit) {
		if (
			/^(?:migrate|switch|move|upgrade) to [a-z][\w.-]* (?:v(?:ersion )?|draft[- ]?|revision )?\d[\w.-]*$/i.test(
				value,
			)
		)
			return "required_migration";
		if (/^node(?:\.js)?\s*>=\s*v?\d+(?:\.\d+){0,2}$/i.test(value)) return "runtime_floor";
		if (/^default [\w -]+ (?:is|are) now [\w .-]+ instead of [\w .-]+(?: \(see .+\))?$/i.test(value))
			return "incompatible_default";
	}
	if (
		/\bnow (?:uses?|requires?) [^.;]+(?:which means|so that) [^.;]+ will only work with [\w@/.-]+ v?\d+(?:\.\d+){0,2} (?:and (?:above|later)|or (?:higher|newer))$/i.test(
			text,
		)
	)
		return "minimum_compatibility";
	if (
		/^(?:exact|matching|identical) version requirement for [\w -]+ (?:to avoid|due to|because of) incompatibilit(?:y|ies)\b/i.test(
			text,
		)
	)
		return "version_constraint";
	if (
		/^(?:dropped|ended|removed) support for (?:Internet Explorer|Safari|Chrome|Firefox|Edge|Windows|Linux|Android|iOS|macOS|[\w-]+ (?:browsers?|runtimes?))(?: [\d.]+)?$/i.test(
			text,
		)
	)
		return "platform_support_ended";
}

function operation(text: string, section: Section) {
	const fix = /^fix(?:ed|es)?(?:\([\w-]+\))?[: ]+/i.test(text);
	const repaired = fix || section === "repair";
	// An arbitrary prefix can be a request or quotation. Strip a topic only inside a repair list.
	const scoped = section === "repair" ? text.replace(/^[\w-]+:\s*/, "") : text;
	const action = scoped.replace(/^fix(?:ed|es)?(?:\([\w-]+\))?:\s*/i, "").replace(/^fix(?:ed|es)?\s+/i, "");
	if (/\b(?:build|building|built)\b/i.test(action)) {
		if (
			fix &&
			/^(?:a )?(?:build|compilation) error (?:on|in|with) [\w .-]+ (?:from|due to|caused by) .+\b(?:signature|api|interface|contract)\b/i.test(
				action,
			)
		)
			return "compatibility_failure";
		return;
	}
	// Domain objects of the operation can be called "dependency" or "test". The toolchain itself is excluded.
	if (fix && /^(?:walk|traverse|resolve|scan) [\w -]+ only (?:from|within|for) [\w -]+$/i.test(action))
		return "restricted_inputs";
	if (
		fix &&
		(/^(?:save|copy|export|load) [\w -]+ from [\w -]+ (?:entry|source|input|file)$/i.test(action) ||
			/^(?:count|result|output|format|report) (?:issue|error|mismatch) (?:after|when|with) .+ (?:option|enabled|disabled)$/i.test(
				action,
			))
	)
		return "operation_repair";
	if (
		fix &&
		/^(?:regression (?:in )?)?(?:parsing|loading|writing|reading|formatting|decoding|encoding|rendering) [\w -]+$/i.test(
			action,
		)
	)
		return "operation_repair";
	if (
		fix &&
		!/\b(?:add|new|extra|some|more|additional|optional|compiler|bundler|toolchain|various|better|improved)\b/i.test(
			action,
		) &&
		/^[\w-]+ (?:[\w-]+ ){0,3}support$/i.test(action)
	)
		return "capability_repair";
	return transformation(action, text) ?? outcome(action) ?? (repaired ? repair(action) : undefined);
}

function transformation(action: string, text: string) {
	if (
		/^(?:now |no longer )?(?:cache|store|send|return|reject|emit|ignore|retry) [\w -]+ (?:>=|<=|[<>])\s*\d+$/i.test(
			action,
		)
	)
		return "numeric_condition";
	if (
		/^(?:clean up|release|close|dispose of|reset|clear|cancel) [\w -]+ (?:in case of|when|after|on) .+/i.test(action)
	)
		return "conditional_state";
	if (
		/^(?:read|parse|pass|convert|treat|interpret|send|emit|return|write) .+ as [\w -]+$/i.test(action) &&
		!/\bas (?:before|usual|needed|expected|previously|normal|described|requested|appropriate|intended|above)\b/i.test(
			action,
		)
	)
		return "data_transformation";
	if (
		/^(?:rename|drop|skip|merge|deduplicate) (?:duplicate|empty|invalid|malformed) (?:headers?|fields?|values?|rows?|keys?|entries|records?)$/i.test(
			action,
		)
	)
		return "data_transformation";
	const fields =
		/^package\.json: (?:switch|move|migrate) from ["`](main|exports|module|browser)["`] to ["`](main|exports|module|browser)["`]$/i.exec(
			text,
		);
	if (fields && fields[1].toLowerCase() !== fields[2].toLowerCase()) return "entry_declaration";
}

function outcome(action: string) {
	// Quoted diagnostics are data. A predicate has to appear outside the quoted value.
	const prose = action.replace(/`[^`]*`|"[^"]*"|‘[^’]*’|“[^”]*”|(?<!\w)'[^']*'/g, "_");
	if (
		/^(?!(?:no|never|old|previous|requested|wanted|possible)\b)(?:[\w-]+ ){1,6}(?:printed|written|sent|logged) to (?:stderr|stdout) (?:on|upon|after|during) (?:first )?(?:import|startup|load|initialization|install)\b/i.test(
			prose,
		)
	)
		return "automatic_output";
	if (
		/^['"`][\w:-]+['"`] is (?:emitted|fired|sent) (?:exactly|at most|at least) (?:once|twice|\d+ times)\b/i.test(
			action,
		)
	)
		return "event_count";
	if (/^[\w -]+ will now (?:throw|warn|report|emit) .+\b(?:error|warning|message|diagnostic)s?$/i.test(action))
		return "current_diagnostic";
	if (
		/\b(?:invalid|misspelled|unknown|malformed)\b.+\bnow warns?\b.+\bthrows?\b.+\b(?:under|when|if|in)\b/i.test(prose)
	)
		return "conditional_diagnostic";
	if (
		/^when set to `[^`]+` \(the default\), (?:output|result|files?) will be in (?:the )?`[^`]+` format$/i.test(action)
	)
		return "default_output";
	if (/\balways (?:go back|reset|return|revert) to _$/i.test(prose)) return "state_transition";
	if (
		/\b(?:complete|finish|stop|terminate)s? (?:once|when) within (?:half|one|\d+)\b.+\b(?:of|from) (?:the )?[\w-]+$/i.test(
			prose,
		)
	)
		return "completion_threshold";
}

function repair(action: string) {
	if (
		/^(?:include|exclude|omit|pass) `[^`]+` (?:in|from|to) .+ (?:event|payload|response|callback|output)$/i.test(
			action,
		)
	)
		return "event_payload";
	if (
		/^(?:accept|allow|recognize|include) .*\b(?:earlier|existing|older|previously)\b.+\b(?:missing|omitted|ignored)\b/i.test(
			action,
		)
	)
		return "restored_input";
	if (/^(?:provide|use|return|choose) .+ (?:when|if) .+/i.test(action) && /\bfallback\b/i.test(action))
		return "conditional_fallback";
	if (/^(?:end|stop|terminate|split|close) [\w -]+ where .+ (?:spec|specification|standard)\b/i.test(action))
		return "parsing_boundary";
	if (/^(?:update|restore|set|clear) [\w -]+ in [\w$.]+\(\)$/i.test(action)) return "state_transition";
	if (/^(?:update|correct|revise) (?:the )?(?:syntax|grammar|precedence|format) for [\w-]+$/i.test(action))
		return "data_rule";
	if (/^(?:skip|avoid|prevent) \w+ing .+ (?:that|which) already (?:has|have|contains?)\b/i.test(action))
		return "conditional_skip";
	if (/^(?:print|write|show|report|emit|display) .+ only (?:when|if) .+/i.test(action)) return "conditional_output";
	if (/^[\w$.]+ might be (?:blocked|lost|ignored|skipped) by [\w .-]+$/i.test(action)) return "intermittent_failure";
	if (
		/^(?:apply|reset|reserve|match|align|restore|adjust) .*\b(?:attributes?|margin|padding|backgrounds?|space|height|width|size|color|position|alignment)\b/i.test(
			action,
		)
	)
		return "presentation_repair";
	if (/^[\w -]+ (?:size|alignment|position|height|width|color) (?:issue|bug|error)$/i.test(action))
		return "presentation_repair";
}
