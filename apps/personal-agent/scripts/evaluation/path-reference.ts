// Cross-check the offline V2 projection with the real rule task and standalone inbox decision.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { freezeInput } from "../../src/analysis/snapshots.ts";
import { decide } from "../../src/inbox/decision.ts";
import type { Agent } from "../../src/runtime/startup.ts";
import type { PathInput, PathPrediction } from "./path-match.ts";

export async function referencePath(
	host: Agent,
	analysisId: string,
	releaseIds: string[],
	input: PathInput,
): Promise<PathPrediction> {
	const { projectSnapshotRef, packageName, targetVersion, triggerId } = input;
	const frozen = freezeInput(host.directory, {
		ownerId: "demo",
		analysisId,
		projectId: projectSnapshotRef,
		packageName,
		targetVersion,
		releaseIds,
	});
	assert.equal(frozen.projectSnapshotRef, input.projectHash);
	const { taskId } = await host.submitAnalysis(frozen);
	await host.harness.waitForTask(taskId, context);
	const record = await host.lookupAnalysis(frozen.ownerId, analysisId);
	assert(record?.report);
	const { report, evidence } = record;
	const range = evidence.find((entry) => entry.kind === "load_releases")?.value;
	const changes = evidence.find((entry) => entry.kind === "extract_changes")?.value;
	const usage = evidence.find((entry) => entry.kind === "find_usage")?.value;
	assert(range && changes && usage);
	assert.deepEqual(range, input.range);
	// Manual tasks never enqueue a notice. Only evaluate the policy, with the same frozen trigger.
	const suggestion = decide(
		{
			subscriptionId: "offline-probe",
			releaseId: triggerId,
			ruleVersion: 1,
			rule: {
				minimumImpact: "high",
				changeTypes: input.rule === "high-breaking-v1" ? ["breaking"] : ["breaking", "removal"],
			},
		},
		report,
		range,
		changes,
		usage,
	);
	const { kind: impact, reason } = report.impact;
	return {
		projectSnapshotRef,
		impact,
		reason,
		locations: impact === "affected" ? usage.imports : [],
		candidates: impact === "uncertain" ? usage.imports : [],
		notification: suggestion.kind === "notify" ? "send" : suggestion.kind,
	};
}
