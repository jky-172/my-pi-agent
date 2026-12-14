// Real SQLite fault injection, using the same independent oracles as the standalone experiment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, runToolRecovery, runTrial } from "../scripts/analysis-experiment.ts";

for (const trial of plan()) {
	test(`Dependency analysis ${trial.id} (${trial.kind})`, { timeout: 150_000 }, async () => {
		if (trial.id === "K") {
			const recovery = await runToolRecovery();
			assert.equal(recovery.repeated, 0);
			assert.equal(recovery.impact, "affected");
			assert.equal(recovery.evidenceRefs.length, 5);
			assert.equal(recovery.releaseSnapshotRefs.length, 1);
			return;
		}
		await runTrial(trial);
		assert.equal(trial.status, "passed", trial.error);
	});
}
