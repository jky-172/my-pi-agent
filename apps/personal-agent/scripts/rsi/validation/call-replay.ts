// Read-only replay of the authorized round-four AI development study. No risk labels or formal verdict.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type Label, type Prediction, type Site, score } from "../../npm-p0/week3/score.ts";
import { read, verify } from "../archive.ts";
import type { Observation } from "../policy.ts";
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

function replay(dir: string, pin: string, root: string) {
	const plan = openPlan(dir, pin);
	assert.equal(plan.kind, "development");
	const { baseline, candidate, usage, evidence } = reopen(dir, pin, root, plan);
	const vault = join(dir, "private");
	verify(vault, plan.labels);
	const scope = read<{ source: string; independentEligible: boolean; spec: string }>(vault, "scope.json");
	assert.equal(scope.source, plan.screen);
	assert.equal(scope.spec, "v1 D-070");
	assert.equal(scope.independentEligible, false);
	const refs = read<Reference[]>(vault, "reference-calls.json");
	assert.equal(refs.length, plan.inputs.length);
	assert.equal(refs.filter((r) => r.sites.length).length, plan.positives);
	assert.equal(refs.length - plan.positives, plan.controls);
	const inputs = refs.map(({ caseId, from, to, independent, risk }, i) => {
		assert.equal(caseId, plan.inputs[i].client.snapshot);
		assert.equal(independent, false);
		assert.equal(risk, null);
		return { caseId, from, to, upstream: plan.inputs[i].name };
	});
	const labels: Label[] = refs.map(({ caseId, sites, gap, independent }) => ({
		caseId,
		sites,
		complete: gap ? [] : ["call"],
		outcome: "insufficient",
		review: "pending",
		independent,
		evidence: [],
	}));
	function predictions(rows: Observation[], group: "B" | "R"): Prediction[] {
		return rows.map(({ sites, risk }, i) => {
			assert.equal(risk, false, "unexpected_warning");
			return {
				caseId: refs[i].caseId,
				group,
				sites,
				decision: "unknown",
				reason: null,
				claims: [],
				status: "completed",
				ms: null,
				microCny: 0,
			};
		});
	}
	const scored = score(inputs, [...predictions(baseline.rows, "B"), ...predictions(candidate.rows, "R")], labels);
	const pair = scored.pairs.find((p) => p.pair === "R/B");
	assert(pair && pair.planned.bothCompleted === refs.length);
	function arm(group: "B" | "R") {
		const rows = scored.rows
			.filter((r) => r.group === group)
			.map((r) => {
				const loc = r.locations.find((l) => l.kind === "call");
				assert(loc);
				return loc;
			});
		return {
			knownTop3: rows.filter((r) => r.knownTop.length).length,
			knownSites: rows.reduce((sum, r) => sum + r.known.length, 0),
			completeTop3: rows.filter((r) => r.top3).length,
			strict: {
				tp: rows.reduce((sum, r) => sum + (r.strict?.tp ?? 0), 0),
				fp: rows.reduce((sum, r) => sum + (r.strict?.fp ?? 0), 0),
				fn: rows.reduce((sum, r) => sum + (r.strict?.fn ?? 0), 0),
			},
			controls: ["普通反例", "边界反例"].map((category) => {
				const subset = rows.filter((_, i) => refs[i].category === category);
				assert(subset.every((r) => r.strict && r.top3 === null));
				return {
					category,
					total: subset.length,
					falsePositiveCases: subset.filter((r) => r.extras?.length).length,
				};
			}),
			rows,
		};
	}
	const { rows: left, ...base } = arm("B");
	const { rows: right, ...next } = arm("R");
	const rows = refs.map(({ id, category, gap }, i) => ({
		id,
		category,
		gap,
		name: inputs[i].upstream,
		base: left[i],
		next: right[i],
		delta: pair.rows[i],
	}));
	const gained = rows.filter((r) => !r.base.knownTop.length && r.next.knownTop.length).length;
	const lost = rows.filter((r) => r.base.knownTop.length && !r.next.knownTop.length).length;
	const lostSites = rows.reduce((sum, r) => sum + r.delta.lostSites.length, 0);
	return {
		summary: {
			pin,
			root,
			labels: plan.labels,
			formal: "not_run",
			published: false,
			optimizer: "M0",
			live: "P0",
			count: refs.length,
			positives: plan.positives,
			controls: plan.controls,
			knownCalls: refs.reduce((n, r) => n + r.sites.length, 0),
			completePositives: pair.planned.eligible,
			completeCases: pair.planned.errorsScored,
			base,
			next,
			gained,
			lost,
			lostSites,
			addedErrorsOnComplete: pair.planned.addedErrors,
			usage,
			isolation: evidence,
		},
		rows,
	};
}

if (import.meta.main) {
	const [dir, pin, root, detail] = process.argv.slice(2);
	const result = replay(dir, pin, root);
	console.log(JSON.stringify(detail === "private" ? result : result.summary, null, 2));
}
