// Score frozen downstream predictions. All evidence and labels come from the caller after sealing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { classification } from "../../evaluation/claims.ts";

const arms = ["A", "B", "C", "D", "E", "R"] as const;
const kinds = ["import", "member", "call", "config", "diagnostic"] as const;
export type Group = (typeof arms)[number];
export type Kind = (typeof kinds)[number];
export type Site = {
	file: string;
	line: number;
	column: number;
	kind: Kind;
	entry: string;
	exportName: string;
	members: string[];
};
export type ScoreInput = { caseId: string; upstream: string; from: string; to: string; tsNamed?: boolean };
export type Decision = "risk" | "no_risk" | "regression" | "passed" | "unknown";
export type Claim = {
	from: string;
	to: string;
	site: Site | null;
	check: string | null;
	scope: "static" | "tested" | "all";
	decision: Decision;
};
export type Prediction = {
	caseId: string;
	group: Group;
	status: "completed" | "failed" | "timeout" | "not_run" | "unsupported";
	sites: Site[];
	decision: Decision;
	reason: string | null;
	ms: number | null;
	microCny: number | null;
	claims: Claim[];
};
export type Label = {
	caseId: string;
	sites: Site[];
	complete: Kind[];
	outcome: "regression" | "passed" | "insufficient";
	independent: boolean;
	review: "pending" | "signed";
	evidence: { check: string; decisions: Decision[]; sites: Site[] }[];
};

type Row = ReturnType<typeof evaluate>;
type Pair = ReturnType<typeof compare>;
const comparisons = [
	["C", "B", "call"],
	["R", "B", "call"],
	["E", "D", "diagnostic"],
	["E", "C", "call"],
	["B", "A", "import"],
] as const;

/** Join by planned ID, keeping missing predictions and failed attempts in the denominator. */
export function score(inputs: readonly ScoreInput[], predictions: readonly Prediction[], labels: readonly Label[]) {
	const plan = new Set(inputs.map((i) => i.caseId));
	assert.equal(plan.size, inputs.length, "duplicate_case");
	assert.equal(labels.length, plan.size, "label_count");
	const answers = new Map(labels.map((l) => [l.caseId, l]));
	const received = new Map<Group, Map<string, Prediction>>();
	for (const group of arms) received.set(group, new Map());
	for (const p of predictions) {
		const records = received.get(p.group);
		assert(records && plan.has(p.caseId), "unplanned_prediction");
		assert(!records.has(p.caseId), "duplicate_prediction");
		assert(p.ms === null || (Number.isFinite(p.ms) && p.ms >= 0));
		assert(p.microCny === null || (Number.isSafeInteger(p.microCny) && p.microCny >= 0));
		for (const site of p.sites) validatePosition(site);
		records.set(p.caseId, p);
	}
	const rows = inputs.flatMap((input) => {
		const label = answers.get(input.caseId);
		assert(label, "missing_label");
		for (const site of label.sites) validatePosition(site);
		return arms.map((group) => evaluate(input, label, group, received.get(group)?.get(input.caseId)));
	});
	const byArm = (group: Group) => rows.filter((r) => r.group === group);
	const groups = arms.map((group) => summarize(group, byArm(group)));
	const pairs = comparisons.map(([next, base, kind]) => {
		const prior = byArm(base);
		const changes = byArm(next).map((r, i) => compare(r, prior[i], kind));
		const common = changes.filter((r) => r.common);
		return {
			pair: `${next}/${base}`,
			kind,
			rows: changes,
			planned: gains(changes),
			common: gains(common),
			tsNamed: base === "A" ? gains(common.filter((r) => r.tsNamed)) : null,
		};
	});
	// Only this projection is handed to reviewers. A fixed permutation makes the form replayable.
	const blind = predictions
		.filter((p) => p.status === "completed")
		.map((p) => ({
			id: reviewId(p.caseId, p.group),
			caseId: p.caseId,
			decision: p.decision,
			claims: p.claims.map(({ from, to, site, check, decision, scope }) => ({
				from,
				to,
				site: site && position(site),
				check,
				decision,
				scope,
			})),
			review: "pending",
		}))
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return { rows, groups, pairs, blind };
}

// Archive boundary: never let a path alias change line de-duplication or a zero-based label match.
function validatePosition({ file, line, column }: Site) {
	assert(
		file && !/[\\:\0]/.test(file) && file.split("/").every((part) => part && part !== "." && part !== ".."),
		"source_path",
	);
	assert(Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column > 0, "source_coordinates");
}

function reviewId(id: string, group: Group) {
	return createHash("sha256").update(id).update("\0").update(group).digest("hex").slice(0, 16);
}

function position({ file, line, column, kind, entry, exportName, members }: Site): Site {
	return { file, line, column, kind, entry, exportName, members };
}

function evaluate(input: ScoreInput, label: Label, group: Group, p?: Prediction) {
	const status = p?.status ?? "missing";
	const done = p?.status === "completed";
	const decision = done ? p.decision : "unknown";
	const execution = group === "D" || group === "E";
	const positive = execution ? "regression" : "risk";
	const negative = execution ? "passed" : "no_risk";
	assert(decision === "unknown" || decision === positive || decision === negative, "wrong_phase");
	const sites = done ? distinct(p.sites, sameBinding) : [];
	const ranked = distinct(sites, sameLine).slice(0, 3);
	const targets = kinds.filter((kind) => {
		if (group === "A") return kind === "import";
		if (group === "D") return kind === "diagnostic";
		return execution || kind !== "diagnostic";
	});
	const locations = targets.map((kind) => match(label, sites, ranked, kind, group));
	const issues = done ? explanations(input, label, p) : null;
	return {
		caseId: input.caseId,
		upstream: input.upstream.toLowerCase(),
		tsNamed: input.tsNamed ?? false,
		group,
		status,
		reason: p?.reason ?? null,
		decision,
		truth: label.outcome === "insufficient" || label.independent ? label.outcome : ("shared_only" as const),
		review: label.review,
		answer: decision === positive ? "positive" : decision === negative ? "negative" : "abstain",
		top: ranked.map(position),
		locations,
		issues,
		reviewId: done ? reviewId(input.caseId, group) : null,
		ms: p?.ms ?? null,
		microCny: p?.microCny ?? null,
	};
}

function distinct(sites: Site[], equal: (a: Site, b: Site) => boolean) {
	return sites.filter((a, i) => sites.findIndex((b) => equal(a, b)) === i);
}

function sameLine(a: Site, b: Site) {
	return a.line === b.line && a.file === b.file;
}

function sameBinding(a: Site, b: Site) {
	return (
		sameLine(a, b) &&
		a.column === b.column &&
		a.kind === b.kind &&
		a.entry === b.entry &&
		a.exportName === b.exportName &&
		a.members.length === b.members.length &&
		a.members.every((name, i) => name === b.members[i])
	);
}

function difference(a: Site[], b: Site[], equal: (a: Site, b: Site) => boolean) {
	return a.filter((site) => !b.some((other) => equal(site, other)));
}

function match(label: Label, sites: Site[], ranked: Site[], kind: Kind, group: Group) {
	const complete = label.complete.includes(kind);
	const strict = group !== "D" && kind !== "diagnostic";
	const equal = strict ? sameBinding : sameLine;
	const gold = distinct(
		label.sites.filter((s) => s.kind === kind),
		equal,
	);
	const output = distinct(
		sites.filter((s) => s.kind === kind),
		equal,
	);
	// Ranking uses the first slot for a physical line. A lone import cannot count as a call.
	const lines = distinct(gold, sameLine);
	const knownTop = lines.filter((s) => ranked.some((r) => r.kind === kind && sameLine(r, s)));
	const known = gold.filter((s) => output.some((r) => equal(r, s)));
	const extras = complete ? difference(output, gold, equal) : null;
	return {
		kind,
		complete,
		top3: complete && lines.length ? knownTop.length > 0 : null,
		knownTop: knownTop.map(position),
		known: known.map(position),
		extras: extras?.map(position) ?? null,
		strict: strict && extras ? { tp: known.length, fp: extras.length, fn: gold.length - known.length } : null,
	};
}

function explanations(input: ScoreInput, label: Label, p: Prediction) {
	const issues: {
		index: number | null;
		reason: "missing_reference" | "wrong_reference" | "unsupported" | "overclaim";
	}[] = [];
	if (!p.claims.length) issues.push({ index: null, reason: "missing_reference" });
	for (const [index, claim] of p.claims.entries()) {
		const { site, from, to, check, scope, decision } = claim;
		if (scope === "all") issues.push({ index, reason: "overclaim" });
		if (!check || !site || !from || !to) {
			issues.push({ index, reason: "missing_reference" });
			continue;
		}
		const matchSite = site.kind === "diagnostic" ? sameLine : sameBinding;
		const proofs = label.evidence.filter((e) => e.check === check);
		if (
			input.from !== from ||
			input.to !== to ||
			!proofs.length ||
			!p.sites.some((s) => s.kind === site.kind && matchSite(s, site))
		) {
			issues.push({ index, reason: "wrong_reference" });
			continue;
		}
		const supports = proofs.some(
			(e) => e.decisions.includes(decision) && e.sites.some((s) => s.kind === site.kind && matchSite(s, site)),
		);
		const executed = decision === "regression" || decision === "passed";
		if (decision !== p.decision || !supports || (decision !== "unknown" && executed !== (scope === "tested")))
			issues.push({ index, reason: "unsupported" });
	}
	return issues;
}

function rate(numerator: number, denominator: number) {
	return { numerator, denominator, value: denominator ? numerator / denominator : null };
}

function sum(values: (number | null)[]) {
	let total = 0;
	for (const value of values) {
		if (value === null) return null;
		total += value;
	}
	return total;
}

function summarize(group: Group, rows: Row[]) {
	const count = (status: Row["status"]) => rows.filter((r) => r.status === status).length;
	const issues = rows.flatMap((r) => r.issues ?? []);
	const issue = (reason: (typeof issues)[number]["reason"]) => issues.filter((e) => e.reason === reason).length;
	const units = repositories(rows);
	const target = group === "A" ? "import" : group === "D" ? "diagnostic" : "call";
	return {
		group,
		planned: rows.length,
		completed: count("completed"),
		failed: count("failed"),
		timeout: count("timeout"),
		unsupported: count("unsupported"),
		notRun: count("not_run"),
		missing: count("missing"),
		top3: kinds
			.filter((k) => rows.some((r) => r.locations.some((l) => l.kind === k)))
			.map((kind) => ({
				kind,
				...locations(rows, kind),
			})),
		strict: strictCounts(rows.flatMap((r) => r.locations)),
		impact: impact(rows),
		explanations: {
			checked: count("completed"),
			withoutIssues: rows.filter((r) => r.issues?.length === 0).length,
			missing: issue("missing_reference"),
			wrong: issue("wrong_reference"),
			unsupported: issue("unsupported"),
			overclaim: issue("overclaim"),
		},
		cost: { ms: sum(rows.map((r) => r.ms)), microCny: sum(rows.map((r) => r.microCny)) },
		macro: {
			upstreams: units.length,
			kind: target,
			top3: average(units.map((u) => locations(u, target).rate.value)),
			strictF1: average(units.map((u) => strictCounts(u.flatMap((r) => r.locations))?.f1 ?? null)),
			coverage: average(units.map((u) => impact(u).coverage.value)),
			recall: average(units.map((u) => impact(u).recall.value)),
		},
	};
}

function repositories<T extends { upstream: string }>(rows: T[]) {
	return [...Map.groupBy(rows, (r) => r.upstream).values()];
}

function average(raw: (number | null)[]) {
	const values = raw.filter((n) => n !== null);
	return { upstreams: values.length, value: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null };
}

function locations(rows: Row[], kind: Kind) {
	const matches = rows.flatMap((r) => r.locations.filter((l) => l.kind === kind));
	const partial = matches.filter((l) => !l.complete);
	return {
		rate: rate(matches.filter((l) => l.top3).length, matches.filter((l) => l.top3 !== null).length),
		strict: strictCounts(matches),
		partial: {
			cases: partial.length,
			knownTop: partial.flatMap((l) => l.knownTop).length,
			known: partial.flatMap((l) => l.known).length,
		},
	};
}

function strictCounts(matches: Row["locations"]) {
	const scored = matches.flatMap((m) => (m.strict ? [m.strict] : []));
	if (!scored.length) return null;
	const total = (field: "tp" | "fp" | "fn") => scored.reduce((n, s) => n + s[field], 0);
	return classification(total("tp"), total("fp"), total("fn"));
}

function impact(rows: Row[]) {
	const cells = (truth: Label["outcome"]) => {
		const subset = rows.filter((r) => r.truth === truth);
		const count = (answer: string) => subset.filter((r) => r.answer === answer).length;
		return {
			total: subset.length,
			positive: count("positive"),
			negative: count("negative"),
			abstain: count("abstain"),
		};
	};
	const regression = cells("regression"),
		passed = cells("passed"),
		insufficient = cells("insufficient");
	return {
		regression,
		passed,
		insufficient,
		sharedOnly: rows.filter((r) => r.truth === "shared_only").length,
		coverage: rate(
			regression.positive + regression.negative + passed.positive + passed.negative,
			regression.total + passed.total,
		),
		recall: rate(regression.positive, regression.total),
		missed: regression.total - regression.positive,
		falseConfirmations: passed.positive,
		forced: insufficient.positive + insufficient.negative,
	};
}

function delta(next: number | null, base: number | null) {
	return next === null || base === null ? null : next - base;
}

function compare(next: Row, base: Row, kind: Kind) {
	const after = next.locations.find((l) => l.kind === kind);
	const before = base.locations.find((l) => l.kind === kind);
	assert(after && before && next.caseId === base.caseId);
	const attempted = (r: Row) => r.status === "completed" || r.status === "failed" || r.status === "timeout";
	const change = after.top3 === null || before.top3 === null ? null : Number(after.top3) - Number(before.top3);
	const same = kind === "diagnostic" ? sameLine : sameBinding;
	return {
		caseId: next.caseId,
		upstream: next.upstream,
		tsNamed: next.tsNamed,
		common: attempted(next) && attempted(base),
		baseStatus: base.status,
		nextStatus: next.status,
		baseDecision: base.decision,
		nextDecision: next.decision,
		baseTop3: before.top3,
		nextTop3: after.top3,
		result: change === null ? null : change > 0 ? "win" : change < 0 ? "loss" : "tie",
		gainedLines: difference(after.knownTop, before.knownTop, sameLine),
		lostLines: difference(before.knownTop, after.knownTop, sameLine),
		gainedSites: difference(after.known, before.known, same),
		lostSites: difference(before.known, after.known, same),
		addedErrors: after.extras && before.extras ? difference(after.extras, before.extras, same) : null,
		extraFalseConfirmation: next.truth === "passed" && next.answer === "positive" && base.answer !== "positive",
		baseIssues: base.issues?.length ?? null,
		nextIssues: next.issues?.length ?? null,
		baseMs: base.ms,
		nextMs: next.ms,
		deltaMs: delta(next.ms, base.ms),
		baseMicroCny: base.microCny,
		nextMicroCny: next.microCny,
		deltaMicroCny: delta(next.microCny, base.microCny),
	};
}

function gains(rows: Pair[]) {
	const count = (result: string) => rows.filter((r) => r.result === result).length;
	const wins = count("win"),
		losses = count("loss"),
		ties = count("tie"),
		net = wins - losses;
	const deltaMicroCny = sum(rows.map((r) => r.deltaMicroCny));
	const eligible = rows.filter((r) => r.result !== null);
	return {
		cases: rows.length,
		bothCompleted: rows.filter((r) => r.baseStatus === "completed" && r.nextStatus === "completed").length,
		eligible: eligible.length,
		wins,
		ties,
		losses,
		net,
		extraFalseConfirmations: rows.filter((r) => r.extraFalseConfirmation).length,
		addedErrors: rows.flatMap((r) => r.addedErrors ?? []).length,
		errorsScored: rows.filter((r) => r.addedErrors !== null).length,
		baseMs: sum(rows.map((r) => r.baseMs)),
		nextMs: sum(rows.map((r) => r.nextMs)),
		deltaMs: sum(rows.map((r) => r.deltaMs)),
		deltaMicroCny,
		microCnyPerNetHit: net > 0 && deltaMicroCny !== null ? deltaMicroCny / net : null,
		macroNetRate: average(
			repositories(eligible).map(
				(u) => u.reduce((n, r) => n + Number(r.nextTop3) - Number(r.baseTop3), 0) / u.length,
			),
		),
	};
}
