// Fixed-instruction FunSearch over the same sixteen data rules as the human controls.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { assess, type Evaluate, type Fitness } from "./fitness.ts";
import { samples } from "./practice.ts";
import { modelPlan, type ProposalInput, type ProposalResult } from "./proposer.ts";
import { humanPairs, type Rule, readRule } from "./rules.ts";

export type Limits = {
	rounds: number;
	candidates: number;
	modelRequests: number;
	tokens: number;
	microCny: number;
	wallMs: number;
};
type Propose = (
	input: ProposalInput,
	remainingMs: number,
	onSend: (bodyHash: string) => void,
) => Promise<ProposalResult>;
type Source = { kind: "fixed" } | { kind: "model"; propose: Propose };
type RecordEvent = (event: { kind: string; [key: string]: unknown }) => void;
export type Candidate = { id: number; rule: Rule; fitness: Fitness };
type Edit = ProposalInput["tried"][number];

export const seed = humanPairs[0].primary.rule;
const bindings = humanPairs[1].primary.rule.bindings;
const fixed = [
	{ bindings: ["var"], order: "rank" },
	{ bindings: ["direct"], order: "rank" },
	{ bindings: ["var", "alias"], order: "rank" },
	{ bindings: ["var"], order: "rank" },
	{ bindings: ["var", "alias"], order: "callsFirst" },
	{ bindings: [], order: "unknown" },
];

/** Run up to three two-proposal rounds, then open selection once for a frozen shortlist. */
export async function search(
	source: Source,
	limits: Limits,
	evaluate: Evaluate,
	append: RecordEvent,
	deadline = performance.now() + limits.wallMs,
) {
	const remaining = () => Math.floor(deadline - performance.now());
	const spent = { candidates: 0, modelRequests: 0, tokens: 0, microCny: 0 };
	// The transport can catch an exception from its pre-send hook. A broken journal must
	// still abort the run, even if a subsequent write would succeed.
	let writeFailure: { cause: unknown } | undefined;
	const record: RecordEvent = (event) => {
		if (writeFailure) throw writeFailure.cause;
		try {
			append(event);
		} catch (cause) {
			writeFailure = { cause };
			throw cause;
		}
	};
	const propose = proposals(source, limits, spent, record, remaining);
	const practice = samples("practice");
	const seen = new Set([identity(seed)]);
	const tried = new Map<number, Set<Edit>>();
	function stop(reason: string) {
		const pending = reason === "unsettled" ? { tokens: modelPlan.tokens, microCny: modelPlan.microCny } : null;
		record({ kind: "stopped", reason, spent, pending });
		return { kind: "stopped", reason, spent, pending, rule: seed } as const;
	}
	assert(Number.isSafeInteger(limits.rounds) && limits.rounds >= 1 && limits.rounds <= 3, "invalid_rounds");
	try {
		if (remaining() <= 0) return stop("wall_budget");
		const base = await assess(evaluate, practice, seed, remaining());
		record({ kind: "baseline", counts: base.fitness.counts, usage: base.usage });
		if (base.fitness.rejection) return stop("invalid_baseline");
		let pool: Candidate[] = [{ id: 0, rule: seed, fitness: base.fitness }];
		for (let round = 1; round <= limits.rounds; round++) {
			// Freeze the two parents together so the first child cannot crowd out the second parent.
			const parents = [pool[0], pool[1] ?? pool[0]];
			for (const parent of parents) {
				const visited = tried.get(parent.id) ?? new Set<Edit>();
				tried.set(parent.id, visited);
				const result = await propose(round, parent, visited);
				if (result.kind === "stop") return stop(result.reason);
				const { slot, text } = result;
				const change = mutation(text, parent.rule);
				if (change.edit) visited.add(change.edit);
				if (change.kind === "invalid" || seen.has(change.key)) {
					record({
						kind: "reject",
						...slot,
						reason: change.kind === "invalid" ? change.reason : "duplicate",
						edit: change.edit,
					});
					continue;
				}
				seen.add(change.key);
				const { fitness, usage } = await assess(evaluate, practice, change.rule, remaining(), parent.fitness);
				const candidate = { id: slot.attempt, rule: change.rule, fitness };
				const reason = fitness.rejection ?? (compare(candidate, parent) >= 0 ? "parent_preferred" : null);
				if (!reason) pool = shortlist([...pool, candidate]);
				record({
					kind: "practice",
					...slot,
					edit: change.edit,
					rule: change.rule,
					counts: fitness.counts,
					usage,
					reason: reason ?? (pool.includes(candidate) ? null : "pool_limit"),
					pool: pool.map((p) => p.id),
				});
				if (remaining() <= 0) return stop("wall_budget");
			}
		}

		const selection = await select(pool, evaluate, remaining, record);
		if (selection.kind === "stop") return stop(selection.reason);
		return { ...selection, spent };
	} catch {
		if (writeFailure) throw writeFailure.cause;
		return stop(remaining() <= 0 ? "wall_budget" : "prediction_failed");
	}
}

type Spent = Omit<Limits, "rounds" | "wallMs">;

function proposals(source: Source, limits: Limits, spent: Spent, record: RecordEvent, remaining: () => number) {
	const held =
		source.kind === "fixed"
			? { modelRequests: 0, tokens: 0, microCny: 0 }
			: { modelRequests: 1, tokens: modelPlan.tokens, microCny: modelPlan.microCny };

	function stop(reason: string) {
		return { kind: "stop", reason } as const;
	}
	return async (round: number, parent: Candidate, visited: Set<Edit>) => {
		const { counts } = parent.fitness;
		if (remaining() <= 0) return stop("wall_budget");
		if (spent.candidates >= limits.candidates) return stop("candidate_budget");
		if (spent.modelRequests + held.modelRequests > limits.modelRequests) return stop("request_budget");
		if (spent.tokens + held.tokens > limits.tokens) return stop("token_budget");
		if (spent.microCny + held.microCny > limits.microCny) return stop("cost_budget");
		const attempt = ++spent.candidates;
		const slot = { round, attempt, parent: parent.id };
		const input: ProposalInput = {
			parent: parent.rule,
			attempt,
			tried: [...visited],
			top3: counts.top3,
			strict: counts.strict,
			positives: counts.positives,
			sites: counts.sites,
		};
		record({ kind: "reserve", ...slot, held, remainingMs: remaining() });
		const ms = remaining();
		if (ms <= 0) return stop("wall_budget");
		const start = performance.now();
		let result: ProposalResult;
		try {
			result =
				source.kind === "model"
					? await source.propose(input, ms, (bodyHash) => record({ kind: "wire", ...slot, bodyHash }))
					: {
							kind: "settled",
							text: JSON.stringify(fixed[attempt - 1]),
							tokens: 0,
							microCny: 0,
							status: "fixed",
							bodyHash: null,
						};
		} catch {
			// Exceptions may follow delivery. Keep the reservation until accounting is reconciled.
			result = { kind: "unsettled", status: "unknown", bodyHash: null };
		}
		const elapsedMs = performance.now() - start;
		// Only the transport's verified not_sent receipt proves the reservation can be released.
		if (result.kind === "unsettled" && result.status === "not_sent") {
			record({ kind: "not_sent", ...slot, elapsedMs });
			return stop(remaining() <= 0 ? "wall_budget" : "not_sent");
		}
		spent.modelRequests += held.modelRequests;
		if (result.kind === "unsettled") {
			record({
				kind: "unsettled",
				...slot,
				status: result.status,
				bodyHash: result.bodyHash,
				held,
				elapsedMs,
			});
			return stop("unsettled");
		}
		const { text, ...receipt } = result;
		spent.tokens += result.tokens;
		spent.microCny += result.microCny;
		record({
			...receipt,
			...slot,
			elapsedMs,
			spent: { ...spent },
			digest: text === null ? null : hash("sha256", text),
		});
		if (result.tokens > held.tokens || result.microCny > held.microCny) return stop("reservation_exceeded");
		if (remaining() <= 0) return stop("wall_budget");

		return { kind: "proposed", slot, text } as const;
	};
}

async function select(pool: Candidate[], evaluate: Evaluate, remaining: () => number, record: RecordEvent) {
	const finalists = pool.filter((c) => c.id !== 0).sort((a, b) => a.id - b.id);
	record({ kind: "freeze", ids: [0, ...finalists.map((c) => c.id)] });
	const selection = samples("selection");
	const control: Buffer[] = [];
	if (remaining() <= 0) return { kind: "stop", reason: "wall_budget" } as const;
	const baseline = await assess(evaluate, selection, seed, remaining(), undefined, control);
	record({ kind: "selection", id: 0, counts: baseline.fitness.counts, usage: baseline.usage });
	if (baseline.fitness.rejection) return { kind: "stop", reason: "invalid_baseline" } as const;
	let best: Candidate = { id: 0, rule: seed, fitness: baseline.fitness };
	let winner = control;
	for (const { id, rule } of finalists) {
		if (remaining() <= 0) return { kind: "stop", reason: "wall_budget" } as const;
		const rows: Buffer[] = [];
		const { fitness, usage } = await assess(evaluate, selection, rule, remaining(), baseline.fitness, rows);
		const candidate = { id, rule, fitness };
		const reason = fitness.rejection ?? (compare(candidate, best) >= 0 ? "incumbent_preferred" : null);
		if (!reason) {
			best = candidate;
			winner = rows;
		}
		record({ kind: "selection", id, counts: fitness.counts, usage, reason });
	}
	if (remaining() <= 0) return { kind: "stop", reason: "wall_budget" } as const;
	return {
		kind: "complete",
		id: best.id,
		rule: best.rule,
		baseline: baseline.fitness.counts,
		selected: best.fitness.counts,
		control,
		winner,
	} as const;
}

export function identity(rule: Rule) {
	let mask = Number(rule.order === "callsFirst");
	for (const kind of bindings) mask = mask * 2 + Number(rule.bindings.includes(kind));
	return mask;
}

/** A previously tested rule may also be reachable through a different parent's single edit. */
export function explored(rule: Rule, seen: ReadonlySet<number>): Edit[] {
	const key = identity(rule);
	const edits: Edit[] = bindings.filter((_, i) => seen.has(key ^ (1 << (bindings.length - 1 - i))));
	if (seen.has(key ^ (1 << bindings.length))) edits.push("order");
	return edits;
}

function mutation(text: string | null, parent: Rule) {
	let rule: Rule;
	try {
		assert(text && text.length <= 512);
		rule = readRule(JSON.parse(text));
	} catch {
		return { kind: "invalid", reason: "invalid_rule", edit: null } as const;
	}
	return singleEdit(rule, parent);
}

/** Enforce the same mutation constraint for a parsed model reply and a local instruction. */
export function singleEdit(rule: Rule, parent: Rule) {
	const edits: Edit[] = bindings.filter((k) => parent.bindings.includes(k) !== rule.bindings.includes(k));
	if (rule.order !== parent.order) edits.push("order");
	if (edits.length !== 1)
		return { kind: "invalid", reason: edits.length ? "multiple_edits" : "duplicate", edit: null } as const;
	return { kind: "valid", rule, key: identity(rule), edit: edits[0] } as const;
}

export function compare(a: Candidate, b: Candidate) {
	const left = a.fitness.counts;
	const right = b.fitness.counts;
	return (
		right.top3 - left.top3 ||
		right.strict - left.strict ||
		a.rule.bindings.length +
			Number(a.rule.order !== "rank") -
			b.rule.bindings.length -
			Number(b.rule.order !== "rank")
	);
}

// Prefer the best score, then a complementary hit pattern, then the next distinct high scores.
export function shortlist(candidates: Candidate[]) {
	const ranked = candidates.sort((a, b) => compare(a, b) || a.id - b.id);
	const pool: Candidate[] = [];
	let covered = 0n;
	while (pool.length < 4 && ranked.length) {
		const index = ranked.findIndex((c) => (c.fitness.hits & ~covered) !== 0n);
		const [next] = ranked.splice(Math.max(0, index), 1);
		if (pool.some((c) => c.fitness.hits === next.fitness.hits)) continue;
		pool.push(next);
		covered |= next.fitness.hits;
	}
	return pool;
}
