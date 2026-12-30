// Paired development replay on sealed observations. No target execution, tuning, or policy writes.
import assert from "node:assert/strict";
import { join } from "node:path";
import type { rank } from "../../../src/analysis/call-index.ts";
import { reorder } from "../../../src/evolution/static.ts";
import { type Label, type Prediction, type Site, score } from "../../npm-p0/week3/score.ts";
import { filePin, read, verify } from "../archive.ts";
import { replay } from "../main.ts";
import {
	type Action,
	actions,
	budget,
	enable,
	type learn,
	type Observation,
	order,
	type Policy,
	p0,
	policyId,
} from "../policy.ts";
import { openPlan } from "./private.ts";
import { reopen } from "./run.ts";

type Reference = {
	id: string;
	caseId: string;
	category: string;
	from: string;
	to: string;
	sites: Site[];
	gap: string | null;
	risk: null;
	independent: false;
};
type Ranked = ReturnType<typeof rank>["ranked"];
type Case = { ref: Reference; name: string; applicable: Action[]; warning: boolean; sites: (policy: Policy) => Site[] };
type Model = ReturnType<typeof learn>;
type Menu = "full" | "callsOnly";

function replaySelection(dir: string, gridPin: string, optimizerPin: string) {
	const grid = join(dir, "grid"),
		hist = join(dir, "seed/synthetic-02"),
		old = join(dir, "../rsi-dev45/run");
	verify(grid, gridPin);
	assert.equal(filePin(dir, "optimizer.json"), optimizerPin);
	const lock = read<{
		registration: string;
		seed: string;
		checkpoint: string;
		M0: Action[];
		M1: Model;
		order: Action[];
	}>(dir, "optimizer.json");
	assert.equal(lock.registration, filePin(grid, "registration.json"));
	assert.equal(read<{ spec: string }>(grid, "reserve.json").spec, lock.registration);
	const reg = read<{
		seed: string;
		planPin: string;
		pred: string;
		budget: typeof budget;
		policy: Policy;
		worker: string;
	}>(grid, "registration.json");
	assert.deepEqual(reg.budget, budget);
	assert.deepEqual(reg.policy, enable(p0, "formatRisk"));
	assert.equal(lock.seed, reg.seed);
	const history = replay(hist, reg.seed);
	assert(history.m1Locked);
	assert.equal(filePin(hist, "optimizer-lock.json"), lock.checkpoint);
	assert.deepEqual(lock.M0, actions);
	assert.deepEqual(lock.M1, history.m1);
	assert.deepEqual(lock.order, order([...actions], "require_gap", lock.M1));
	const plan = openPlan(old, reg.planPin);
	assert.equal(plan.kind, "development");
	const { baseline, candidate, evidence, usage } = reopen(old, reg.planPin, reg.pred, plan);
	const extra = read<{ rows: Observation[]; isolation: unknown; wallMs: number; cpuUs: number; peakKiB: number }>(
		grid,
		"format.json",
	);
	assert.deepEqual(extra.isolation, evidence.probes[0]);
	assert.equal(extra.rows.length, plan.inputs.length);
	assert(extra.wallMs > 0 && extra.cpuUs > 0 && extra.peakKiB > 0);
	const total = usage.wallMs + extra.wallMs;
	assert(total <= budget.wallMs, "grid_budget");
	const vault = join(old, "private");
	verify(vault, plan.labels);
	const refs = read<Reference[]>(vault, "reference-calls.json");
	assert.equal(refs.length, 45);
	assert.equal(plan.inputs.length, 45);
	const cases: Case[] = refs.map((ref, i) => {
		const input = plan.inputs[i],
			left = baseline.rows[i],
			right = candidate.rows[i],
			format = extra.rows[i];
		assert.equal(ref.id, `D${String(i + 1).padStart(3, "0")}`);
		assert.equal(ref.caseId, input.client.snapshot);
		assert.equal(ref.risk, null);
		assert.equal(ref.independent, false);
		assert.equal(ref.sites.length > 0, ref.category === "正例");
		assert(!left.risk && !right.risk);
		assert.equal(typeof format.risk, "boolean", "invalid_format_receipt");
		assert.deepEqual(left.applicable, right.applicable);
		assert.deepEqual(format.sites, left.sites, "format_changed_rank");
		const applicable: Action[] = [];
		if (left.sites.length && input.bodies.some((b) => b.trim())) applicable.push("releaseOrder");
		if (left.applicable.includes("commonJsCalls")) applicable.push("commonJsCalls", "formatRisk");
		assert.deepEqual(format.applicable, applicable);
		// Week-five format warnings depend on production loads, never on the order of ranked locations.
		function sites(policy: Policy) {
			const pool = policy.commonJsCalls ? right.sites : left.sites;
			if (!policy.releaseOrder || !pool.length) return pool;
			// The archive narrows Location to Site. Recheck rank-specific fields at the file boundary.
			const ranked = pool as Ranked;
			assert(ranked.every((s) => typeof s.id === "string" && (s.risk === null || typeof s.risk === "string")));
			const map = new Map(ranked.map((s) => [s.id, s]));
			const { ids } = reorder({ pool: ranked, bodies: input.bodies });
			assert.equal(ids.length, pool.length);
			return ids.map((id) => {
				const site = map.get(id);
				assert(site);
				return site;
			});
		}
		return { ref, name: input.name, applicable, warning: format.risk, sites };
	});
	const groups = partition(cases);
	const comparisons = [];
	for (const split of ["original", "reverse"] as const) {
		for (const menu of ["full", "callsOnly"] as const) {
			const choices = groups.map((group) => {
				const dev = split === "original" ? group.dev : group.test;
				const test = split === "original" ? group.test : group.dev;
				const m0 = search(dev, menu),
					m1 = search(dev, menu, lock.M1);
				assert.deepEqual(new Set(m0.ordered), new Set(m1.ordered));
				assert.equal(m0.attempts.length, m1.attempts.length);
				return { dev: dev.map((r) => r.ref.id), test, m0, m1 };
			});
			const pairs = choices.map(({ dev, test, m0, m1 }) => {
				function evaluate(s: ReturnType<typeof search>) {
					return {
						...s,
						selected: policyId(s.policy),
						result: grade(test, p0, s.policy),
						one: grade(test, p0, s.first === 1 ? s.policyAfterOne : p0),
					};
				}
				return { dev, test: test.map((r) => r.ref.id), M0: evaluate(m0), M1: evaluate(m1) };
			});
			comparisons.push({ split, menu, summary: summarize(pairs), pairs });
		}
	}
	const calls = enable(p0, "commonJsCalls");
	const release = enable(p0, "releaseOrder");
	const reordered = cases.filter((row) => {
		const before = row.sites(p0);
		return row.sites(release).some((site, i) => site !== before[i]);
	});
	const fixed = [p0, enable(p0, "releaseOrder"), enable(p0, "formatRisk"), calls, enable(calls, "formatRisk")].map(
		(policy) => ({ id: policyId(policy), ...grade(cases, p0, policy) }),
	);
	return {
		scope: "development_replay",
		independent: false,
		formal: "not_run",
		retained: "M0",
		live: "P0",
		published: false,
		gridPin,
		optimizerPin,
		budget,
		model: lock.M1,
		reorderEligible: cases.filter((r) => r.applicable.includes("releaseOrder")).map((r) => r.ref.id),
		reorderChanged: reordered.map((r) => r.ref.id),
		learningCost: history.learningCost,
		cost: {
			baselineMs: baseline.wallMs,
			callsMs: candidate.wallMs,
			formatMs: extra.wallMs,
			gridMs: total,
			formatCpuUs: extra.cpuUs,
			formatPeakKiB: extra.peakKiB,
			reused: usage,
			additionalWorkers: 1,
		},
		fixed,
		comparisons,
	};
}

function partition(rows: Case[]) {
	const by = (category: string) => rows.filter((r) => r.ref.category === category);
	const positives = by("正例"),
		ordinary = by("普通反例"),
		boundary = by("边界反例");
	assert.deepEqual([positives.length, ordinary.length, boundary.length], [30, 5, 10]);
	const groups = ordinary.map((r, i) => {
		const p = positives.filter((_, j) => j % 5 === i);
		return { dev: [...p.slice(0, 3), boundary[i], r], test: [...p.slice(3), boundary[5 + i]] };
	});
	assert.equal(new Set(groups.flatMap((g) => [...g.dev, ...g.test].map((r) => r.ref.caseId))).size, 45);
	return groups;
}

function grade(rows: Case[], parent: Policy, policy: Policy) {
	const inputs = rows.map(({ ref, name }) => ({ caseId: ref.caseId, upstream: name, from: ref.from, to: ref.to }));
	const labels: Label[] = rows.map(({ ref }) => ({
		caseId: ref.caseId,
		sites: ref.sites,
		complete: ref.gap ? [] : ["call"],
		outcome: "insufficient",
		review: "pending",
		independent: false,
		evidence: [],
	}));
	function predict(p: Policy, group: "B" | "R"): Prediction[] {
		return rows.map((row) => ({
			caseId: row.ref.caseId,
			group,
			sites: row.sites(p),
			decision: "unknown",
			status: "completed",
			claims: [],
			reason: null,
			ms: null,
			microCny: 0,
		}));
	}
	const scored = score(inputs, [...predict(parent, "B"), ...predict(policy, "R")], labels);
	const pair = scored.pairs.find((p) => p.pair === "R/B");
	assert(pair && pair.planned.bothCompleted === rows.length);
	const hits = (arm: "B" | "R") =>
		scored.rows
			.filter((r) => r.group === arm && r.locations.some((l) => l.kind === "call" && l.knownTop.length))
			.map((r) => r.caseId);
	const base = hits("B"),
		next = hits("R");
	const gained = next.filter((id) => !base.includes(id)).length,
		lost = base.filter((id) => !next.includes(id)).length;
	const lostSites = pair.rows.reduce((n, r) => n + r.lostSites.length, 0);
	const warnings = rows.filter((r) => policy.formatRisk && r.warning).map((r) => r.ref.id);
	const positive = rows.filter((r) => r.ref.sites.length).length;
	const addedErrors = pair.planned.addedErrors;
	const blocked = lost > 0 || lostSites > 0 || addedErrors > 0 || (!parent.formatRisk && warnings.length > 0);
	const accepted = positive > 0 && positive < rows.length && gained > 0 && !blocked;
	const completeAccepted = pair.planned.wins > 0 && !blocked && rows.some((r) => !r.ref.gap && !r.ref.sites.length);
	return {
		positive,
		controls: rows.length - positive,
		base: base.length,
		next: next.length,
		gained,
		lost,
		lostSites,
		addedErrors,
		warnings,
		partial: rows.filter((r) => r.ref.gap).map((r) => r.ref.id),
		accepted,
		completeAccepted,
		hitIds: rows.filter((r) => next.includes(r.ref.caseId)).map((r) => r.ref.id),
	};
}

function search(dev: Case[], menu: Menu, model?: Model) {
	const eligible = actions.filter(
		(a) => (menu === "full" || a !== "formatRisk") && dev.some((r) => r.applicable.includes(a)),
	);
	const ordered = order(eligible, eligible.includes("commonJsCalls") ? "require_gap" : "other", model);
	let policy = p0,
		policyAfterOne = p0,
		first: number | null = null;
	const attempts = [];
	for (const action of ordered.slice(0, budget.candidates)) {
		const candidate = enable(policy, action);
		const result = grade(dev, policy, candidate);
		attempts.push({ action, parent: policyId(policy), candidate: policyId(candidate), result });
		if (result.accepted) {
			assert(grade(dev, p0, candidate).accepted);
			first ??= attempts.length;
			policy = candidate;
		}
		if (attempts.length === 1) policyAfterOne = policy;
	}
	return { ordered, first, attempts, policy, policyAfterOne };
}

type Arm = ReturnType<typeof search> & { result: ReturnType<typeof grade>; one: ReturnType<typeof grade> };
function summarize(rows: { M0: Arm; M1: Arm }[]) {
	function totals(arm: "M0" | "M1") {
		const sides = rows.map((r) => r[arm]);
		return {
			success: sides.filter((s) => s.result.accepted).length,
			completeSuccess: sides.filter((s) => s.result.completeAccepted).length,
			oneSuccess: sides.filter((s) => s.one.accepted).length,
			first: sides.map((s) => s.first),
			attempts: sides.reduce((n, s) => n + s.attempts.length, 0),
			hits: sides.reduce((n, s) => n + s.result.next, 0),
			lost: sides.reduce((n, s) => n + s.result.lost, 0),
			lostSites: sides.reduce((n, s) => n + s.result.lostSites, 0),
			errors: sides.reduce((n, s) => n + s.result.addedErrors, 0),
			warnings: sides.reduce((n, s) => n + s.result.warnings.length, 0),
		};
	}
	const count = (a: boolean, b: boolean) =>
		rows.filter((r) => r.M0.result.accepted === a && r.M1.result.accepted === b).length;
	const pairs = rows.map((r) => Number(r.M1.result.accepted) - Number(r.M0.result.accepted));
	const gained = rows.flatMap((r) => r.M1.result.hitIds.filter((id) => !r.M0.result.hitIds.includes(id)));
	const lost = rows.flatMap((r) => r.M0.result.hitIds.filter((id) => !r.M1.result.hitIds.includes(id)));
	return {
		groups: rows.length,
		M0: totals("M0"),
		M1: totals("M1"),
		both: count(true, true),
		neither: count(false, false),
		m0Only: count(true, false),
		m1Only: count(false, true),
		gained,
		lost,
		pairedDifference: pairs,
	};
}

if (import.meta.main) {
	const [dir, gridPin, optimizerPin] = process.argv.slice(2);
	console.log(JSON.stringify(replaySelection(dir, gridPin, optimizerPin), null, 2));
}
