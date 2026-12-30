// Screen incomplete behavior proposals. Subject mentions here never establish an export or an entry point.
import type { scopeOf } from "./release-facts.ts";

type Span = ReturnType<typeof scopeOf>["clauses"][number];

/** Keep failure explanations with their repair, without letting a named action consume a separate action. */
export function behaviorScope(row: Span[], name: string | null) {
	const groups: { spans: Span[]; subjects: Set<string> }[] = [];
	const coordinated = new Set<Span>();
	for (const span of row) {
		const text = span.text.replace(/^[a-f0-9]{7,40}:\s+/i, "").replace(/\*\*/g, "");
		let group = groups.at(-1);
		if (
			!group ||
			/^(?:fix(?:ed|es)?\b|(?:we )?(?:preserve|reject|prevent|normalize|return|remove|drop|deprecate|ignore|correct|repair)\b|`[\w$]+(?:\(\))?` (?:now|no longer)\b)/i.test(
				text,
			)
		) {
			group = { spans: [], subjects: new Set() };
			groups.push(group);
		}
		group.spans.push(span);
		const visible = text.replace(/\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|"[^"]*"|‘[^’]*’|“[^”]*”/g, "_");
		const targets = repairCalls(visible);
		if (name && targets.length > 1 && targets.includes(name)) coordinated.add(span);
		for (const subject of targets.length ? targets : actionSubjects(visible)) group.subjects.add(subject);
	}
	const allowed: Span[] = [];
	const missing = new Set<string>();
	for (const group of groups) {
		if (!group.subjects.size || (name !== null && group.subjects.has(name))) allowed.push(...group.spans);
		else for (const subject of group.subjects) missing.add(subject);
	}
	return { allowed, missing: [...missing], coordinated };
}

// All the calls in a coordinated repair must be standalone and governed by the same "in".
// Do not extend the target list past an input condition or into a cause or example.
function repairCalls(visible: string) {
	const repair = /^fix(?:ed|es)?(?:\([\w-]+\))?[: ]+\s*(.+)/i.exec(visible);
	if (
		!repair ||
		/\b(?:private|internal|callback|instance|method|examples?|fixtures?|mocks?|tests?|caller|instead of|except|from|due to)\b/i.test(
			visible,
		)
	)
		return [];
	const target = repair[1]
		.split(/\b(?:when|if|because|unless|after|before|while|by|using|via|passed to)\b/i)[0]
		.trim();
	const list = /\bin ((?:`[a-z_$][\w$]*\(\)`(?:, |,? and ))*`[a-z_$][\w$]*\(\)`)[.,;]?$/i.exec(target);
	return list ? [...list[1].matchAll(/`([\w$]+)\(\)`/g)].map((match) => match[1]) : [];
}

function actionSubjects(visible: string) {
	const direct =
		/^`([a-z_$][\w$]*)\(\)` (?:now|no longer) (?:returns?|throws?|rejects?|accepts?|reads?|writes?|emits?|ignores?)\b/i.exec(
			visible,
		);
	if (direct) return [direct[1]];
	const active =
		/^fix(?:es|ed)?(?:\([\w-]+\))?[: ]+\s*(?:the (?:function|export) )?`([a-z_$][\w$]*)(?:\(\))?` (?:sometimes |incorrectly |not )?(?!being\b|having\b|using\b|string\b|setting\b|mapping\b|binding\b)[a-z]+ing\b/i.exec(
			visible,
		);
	if (active) return [active[1]];

	// Scope prefixes in conventional commit headings describe the component, not the call.
	const action = visible.replace(/^(?:[\w./-]+|fix\([\w-]+\)):\s*/i, "");
	const output =
		/^(?:group|format|sort|round|normalize|pad|align|escape|trim|split|merge|encode|decode|preserve|return) `?([a-z_$][\w$]*)\(\)`? (?:[\w-]+ ){0,2}(?:output|results?|digits?|values?|fields?|bytes?|tokens?|characters?|rows?|columns?|entries|keys?)\b/i.exec(
			action,
		);
	if (output) return [output[1]];

	// Failures often explain the preceding sentence. Only the actor list before the failure
	// predicate is eligible. The cause can name several other APIs.
	const failure = /^(.+?) (?:could|can|would|sometimes) (?:fail|hang|crash|throw|stall|time out)\b/i.exec(visible);
	if (
		!failure ||
		/\b(?:after|before|if|when|while|because|by|using|via|from calling|due to|invoking|calling|calls?|example|sample|tests?)\b/i.test(
			failure[1],
		)
	)
		return [];
	return [...failure[1].matchAll(/(?:^|,\s+(?:and )?| and )`([a-z_$][\w$]*)\(\)`(?=,| and |$)/gi)].map(
		(match) => match[1],
	);
}
