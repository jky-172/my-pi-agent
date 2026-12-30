// Recompute the fresh grounded run with the same outcome criteria as the prior independent batch.
import assert from "node:assert/strict";
import { replayGroundedBudget } from "../evaluation/final-budget.ts";
import { replayGroundedPublic } from "../evaluation/final-public.ts";
import { replayGroundedSynthetic } from "../evaluation/final-synthetic.ts";
import { compareCampaign } from "../validation/compare.ts";
import { groundedRoot, verifyGrounded } from "./freeze.ts";

/** Verify the C6 ledger and compare C5 with C6 on the same proposals, entirely offline. */
export async function compareGrounded(root = groundedRoot) {
	return compareCampaign(root, {
		archive: groundedRoot,
		freeze: verifyGrounded(),
		budget: replayGroundedBudget,
		projects: replayGroundedSynthetic,
		releases: replayGroundedPublic,
		versions: ["clauses-5", "clauses-6"],
	});
}

if (import.meta.main) {
	assert(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === "--json"));
	const result = await compareGrounded();
	if (process.argv[2] === "--json") console.log(JSON.stringify(result, null, 2));
	else {
		console.log("Frozen C6 evaluation, offline", result.freeze, result.files);
		console.log("Task tokens use the host trace, including partial usage");
		console.table(result.tasks);
		console.table(result.upstream);
		const { before, after, sensitivity } = result.releases;
		console.table([...before.arms.slice(0, 2), { ...before.arms[2], arm: "C5" }, { ...after.arms[2], arm: "C6" }]);
		console.log("C6 sensitivity to each provisional annotation");
		console.table([sensitivity.first.arms[2], sensitivity.second.arms[2]]);
		console.log("Complete receipts and held amounts by batch");
		console.table(
			result.usage.map(({ batch, requests, knownRequests, knownTokens, estimatedMicroCny, heldMicroCny }) => ({
				batch,
				requests,
				knownRequests,
				knownTokens,
				estimatedMicroCny,
				heldMicroCny,
			})),
		);
		console.log("Cumulative budget in micro-CNY", result.billing);
		console.log("Gate", result.criteria, result.passed);
	}
}
