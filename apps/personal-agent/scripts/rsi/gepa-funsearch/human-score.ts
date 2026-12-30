// Compare each fixed human rule with the sealed CommonJS control, never with a per-case winner.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type Prediction, type Site, score } from "../../npm-p0/week3/score.ts";
import { filePin, read, verify } from "../archive.ts";
import type { Expected, Group } from "../fixtures.ts";
import { type Cell, judge } from "../judge.ts";
import { budget, type Input, type Observation, type Policy } from "../policy.ts";

type Case = { snapshot: string; name: string };
type Reader = (arm: number, index: number) => Observation;
type Complete = Extract<Cell, { kind: "complete" }>;
type Reference = {
	id: string;
	caseId: string;
	category: string;
	from: string;
	to: string;
	sites: Site[];
	gap: string | null;
};
type Grid = { registration: string; cells: (Complete & { policy: Policy })[] };
type Plan = {
	budget: typeof budget;
	cases: { id: string; snapshot: string }[];
	trials: { primary: Group["primary"]; dev: string[]; test: string[] }[];
};

/** After sealing, read each observation once. Arm zero must reproduce the archived fixed control exactly. */
export function scoreHuman(
	dataset: "dev45" | "multi",
	archive: string,
	cases: Case[],
	rows: Reader,
	names: readonly string[],
) {
	assert.equal(new Set(cases.map((c) => c.snapshot)).size, cases.length, "duplicate_snapshot");
	assert(names.length && new Set(names).size === names.length, "invalid_arms");
	const summary = dataset === "dev45" ? calls(archive, cases, rows, names) : multi(archive, cases, rows, names);
	const { positives, completeCalls, fixed } = summary;
	for (const arm of fixed) {
		assert.equal(arm.bothHit + arm.bothMiss + arm.gained + arm.lost, positives);
		assert.equal(arm.strict.tp + arm.strict.fn, completeCalls);
		assert.equal(arm.knownSites, fixed[0].knownSites + arm.gainedSites - arm.lostSites);
		arm.regressed = !!(arm.lost || arm.lostSites || arm.addedErrorsOnComplete || arm.falseRisk || arm.lostRisk);
	}
	return { count: cases.length, controls: cases.length - positives, ...summary };
}

function totals(id: string) {
	return {
		id,
		knownTop3: 0,
		knownSites: 0,
		completeTop3: 0,
		strict: { tp: 0, fp: 0, fn: 0 },
		controls: ["普通反例", "边界反例"].map((category) => ({ category, total: 0, falsePositiveCases: 0 })),
		gained: 0,
		lost: 0,
		bothHit: 0,
		bothMiss: 0,
		gainedSites: 0,
		lostSites: 0,
		addedErrorsOnComplete: 0,
		falseRisk: 0,
		lostRisk: 0,
		regressed: false,
	};
}

type Counts = ReturnType<typeof totals>;
type Match = {
	before: boolean;
	after: boolean;
	known: number;
	strict: Counts["strict"] | null;
	gainedSites: number;
	lostSites: number;
	addedErrors: number;
};

function record(arm: Counts, category: string, match: Match) {
	const { before, after, known, strict } = match;
	arm.knownTop3 += Number(after);
	arm.knownSites += known;
	arm.gainedSites += match.gainedSites;
	arm.lostSites += match.lostSites;
	if (category === "正例") {
		arm.gained += Number(!before && after);
		arm.lost += Number(before && !after);
		arm.bothHit += Number(before && after);
		arm.bothMiss += Number(!before && !after);
	} else {
		const control = arm.controls.find((c) => c.category === category);
		assert(control && strict, "unknown_control");
		control.total++;
		control.falsePositiveCases += Number(strict.fp > 0);
	}
	// Partial reviews can gain or lose known bindings but cannot establish a false positive.
	if (!strict) return;
	arm.completeTop3 += Number(after);
	arm.strict.tp += strict.tp;
	arm.strict.fp += strict.fp;
	arm.strict.fn += strict.fn;
	arm.addedErrorsOnComplete += match.addedErrors;
}

function calls(archive: string, cases: Case[], rows: Reader, names: readonly string[]) {
	const dir = join(archive, "predictions");
	verify(dir, "601603cdb8702dffd3e6f24e12fc977e9f44ca66eeb6193178b23a16fd0bf231");
	const { result } = read<{ result: Complete }>(dir, "cell-candidate.json");
	assert.equal(result.rows.length, cases.length);
	const vault = join(archive, "private");
	verify(vault, "105bf410eeeca086fee9d0068c532336cb6aaaf9f56398912006a5149a636c05");
	const refs = read<Reference[]>(vault, "reference-calls.json");
	assert.equal(refs.length, cases.length);
	const fixed = names.map((name) => ({ ...totals(name), formatHits: null, falseWarnings: null }));
	for (const [i, ref] of refs.entries()) {
		assert.equal(ref.caseId, cases[i].snapshot, "reference_order");
		const base = rows(0, i);
		assert.deepEqual(base, result.rows[i], `prediction_drift:0/${i}`);
		for (const [index, arm] of fixed.entries()) {
			const next = index === 0 ? base : rows(index, i);
			assert.equal(next.risk, false, "unexpected_warning");
			record(arm, ref.category, callMatch(ref, cases[i].name, base, next));
		}
	}
	const complete = refs.filter((r) => !r.gap);
	return {
		dataset: "dev45" as const,
		positives: refs.filter((r) => r.sites.length).length,
		knownCalls: refs.reduce((n, r) => n + r.sites.length, 0),
		completeCases: complete.length,
		completePositives: complete.filter((r) => r.sites.length).length,
		completeCalls: complete.reduce((n, r) => n + r.sites.length, 0),
		formatPositives: null,
		fixed,
	};
}

function callMatch(ref: Reference, upstream: string, base: Observation, next: Observation): Match {
	const { caseId, from, to, sites, gap } = ref;
	const predictions = (["B", "R"] as const).map(
		(group): Prediction => ({
			caseId,
			group,
			sites: group === "B" ? base.sites : next.sites,
			decision: "unknown",
			status: "completed",
			claims: [],
			reason: null,
			ms: null,
			microCny: 0,
		}),
	);
	const result = score([{ caseId, from, to, upstream }], predictions, [
		{
			caseId,
			sites,
			complete: gap ? [] : ["call"],
			outcome: "insufficient",
			review: "pending",
			independent: false,
			evidence: [],
		},
	]);
	const pair = result.pairs.find((p) => p.pair === "R/B");
	assert(pair && pair.planned.bothCompleted === 1);
	const [before, after] = predictions.map(({ group }) => {
		const location = result.rows.find((r) => r.group === group)?.locations.find((l) => l.kind === "call");
		assert(location);
		return location;
	});
	return {
		before: before.knownTop.length > 0,
		after: after.knownTop.length > 0,
		known: after.known.length,
		strict: after.strict,
		gainedSites: pair.rows[0].gainedSites.length,
		lostSites: pair.rows[0].lostSites.length,
		addedErrors: pair.planned.addedErrors,
	};
}

function multi(archive: string, cases: Case[], rows: Reader, names: readonly string[]) {
	const dir = join(archive, "grid");
	verify(dir, "fecb79b93872f77d008d6035d0a5c5a279dc2347b9691f02f1c4e746c6bd569f");
	const { cells, registration } = read<Grid>(dir, "observations.json");
	const p0 = cells.find(({ policy: p }) => !p.commonJsCalls && !p.releaseOrder && !p.formatRisk);
	const old = cells.find(({ policy: p }) => p.commonJsCalls && !p.releaseOrder && p.formatRisk);
	assert(p0 && old && p0.rows.length === cases.length && old.rows.length === cases.length);
	// indexInputs has already verified the large public input file.
	const vault = join(archive, "registration");
	assert.equal(filePin(vault, "seal.json"), registration);
	const { files } = read<{ files: Record<string, string> }>(vault, "seal.json");
	for (const name of ["plan.json", "labels.json"]) assert.equal(filePin(vault, name), files[name], "archive_drift");
	const plan = read<Plan>(vault, "plan.json");
	const truth = read<Record<string, Expected>>(vault, "labels.json");
	assert.deepEqual(plan.budget, budget);
	const snapshots = cases.map((c) => c.snapshot);
	assert.deepEqual(
		plan.cases.map((c) => c.snapshot),
		snapshots,
		"reference_order",
	);
	assert.deepEqual(Object.keys(truth).sort(), snapshots.sort(), "missing_label");
	const ids = plan.cases.map((c) => c.id);
	assert.deepEqual(plan.trials.flatMap((t) => [...t.dev, ...t.test]).sort(), [...ids].sort(), "non_disjoint");
	const fixed = names.map((name) => ({ ...totals(name), formatHits: 0, falseWarnings: 0, original: 0, reverse: 0 }));
	for (const { primary, dev, test } of plan.trials) {
		for (const [split, subset] of [
			["original", test],
			["reverse", dev],
		] as const) {
			const indexes = subset.map((id) => ids.indexOf(id));
			const inputs = indexes.map(
				(i): Input => ({
					name: cases[i].name,
					client: { snapshot: cases[i].snapshot, files: [], gaps: [] },
					before: [],
					after: [],
					bodies: [],
				}),
			);
			const prior = { ...p0, rows: indexes.map((i) => p0.rows[i]) };
			const base = {
				...old,
				rows: indexes.map((i) => {
					const row = rows(0, i);
					assert.deepEqual(row, old.rows[i], `prediction_drift:0/${i}`);
					return row;
				}),
			};
			for (const [index, arm] of fixed.entries()) {
				const next = index === 0 ? base : { ...old, rows: indexes.map((i) => rows(index, i)) };
				// Group success retains the original P0 comparison. All safety deltas use the stronger control.
				const group = judge(primary, inputs, truth, prior, next);
				assert(group.outcome !== "incomplete" && !group.reasons.includes("missing_positive_or_control"));
				arm[split] += Number(group.outcome === "accepted");
				const paired = judge(primary, inputs, truth, base, next);
				assert(paired.outcome !== "incomplete");
				for (const row of paired.rows) {
					record(arm, row.base.top3 === null ? "边界反例" : "正例", {
						before: !!row.base.top3,
						after: !!row.next.top3,
						known: row.next.strict.tp,
						strict: row.next.strict,
						gainedSites: row.addedHits.length,
						lostSites: row.lostHits.length,
						addedErrors: row.addedErrors.length,
					});
					arm.formatHits += Number(row.risk && row.next.risk);
					arm.falseWarnings += Number(!row.risk && row.next.risk);
					arm.falseRisk += Number(row.falseRisk);
					arm.lostRisk += Number(row.lostRisk);
				}
			}
		}
	}
	const labels = Object.values(truth);
	const positives = labels.filter((l) => l.calls.length).length;
	const knownCalls = labels.reduce((n, l) => n + l.calls.length, 0);
	return {
		dataset: "multi" as const,
		positives,
		knownCalls,
		completeCases: cases.length,
		completePositives: positives,
		completeCalls: knownCalls,
		formatPositives: labels.filter((l) => l.risk).length,
		groups: plan.trials.length,
		fixed,
	};
}
