// Replay both archived runs. A second verification of the new proposals cannot substitute for the old requests.
import assert from "node:assert/strict";
import { replayLinesBudget } from "../evaluation/final-budget.ts";
import { replayLinesPublic } from "../evaluation/final-public.ts";
import { replayLinesSynthetic } from "../evaluation/final-synthetic.ts";
import { compareGrounded } from "../grounded/compare.ts";
import { groundedRoot } from "../grounded/freeze.ts";
import { compareCampaign } from "../validation/compare.ts";
import { linesRoot, verifyLines } from "./freeze.ts";
import { pairedMetrics } from "./metrics.ts";

/** Reconcile model calls, line references, labels and source snapshots before reporting any pair. */
export async function compareLines() {
	const baseline = await compareGrounded();
	const current = await compareCampaign(linesRoot, {
		archive: linesRoot,
		freeze: verifyLines(),
		budget: replayLinesBudget,
		projects: replayLinesSynthetic,
		releases: replayLinesPublic,
		versions: ["clauses-6", "clauses-6"],
	});
	assert.equal(baseline.billing.budgetUsedMicroCny, current.billing.initialMicroCny);
	assert.deepEqual(baseline.releases.consensus, current.releases.consensus);
	assert.deepEqual(baseline.releases.after.arms[0], current.releases.after.arms[0]);
	const summary = (run: typeof current) => ({
		tasks: run.tasks,
		marks: run.synthetic.marks.map(({ id, status, reason, correctLocation, multiStepComplete }) => ({
			id,
			status,
			reason,
			correctLocation,
			multiStepComplete,
		})),
		upstream: run.upstream.map(({ id, issues, parsed, proposed, after, drafts }) => ({
			id,
			issues,
			parsed,
			proposed,
			retained: after,
			drafts,
		})),
		public: run.releases.after,
		sensitivity: [run.releases.sensitivity.first.arms[2], run.releases.sensitivity.second.arms[2]],
		usage: run.usage,
		criteria: run.criteria,
		passed: run.passed,
	});
	return {
		before: summary(baseline),
		after: summary(current),
		timing: pairedMetrics(groundedRoot, linesRoot),
		billing: current.billing,
		freeze: current.freeze,
		files: current.files,
		formalHoldout: current.formalHoldout,
		expansion: current.expansion,
	};
}
if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareLines();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		for (const name of ["before", "after"] as const) {
			const run = result[name];
			console.log(name, run.criteria, run.passed);
			console.table(run.tasks);
			console.table(run.public.arms);
			console.table(run.marks);
		}
		console.log(
			"Synthetic timings in milliseconds, full schedule and paired outputs",
			result.timing.synthetic.groups.all,
		);
		console.log("Public extraction, paired outputs", result.timing.public.group.matched);
		console.log("Cumulative budget in micro-CNY", result.billing);
	}
}
