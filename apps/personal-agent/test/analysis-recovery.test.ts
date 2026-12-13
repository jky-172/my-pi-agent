// Real SQLite fault injection, using the same independent oracles as the standalone experiment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, runTrial } from "../scripts/analysis-experiment.ts";

for (const trial of plan()) {
	test(`Dependency analysis ${trial.id} (${trial.kind})`, { timeout: 150_000 }, async () => {
		await runTrial(trial);
		assert.equal(trial.status, "passed", trial.error);
	});
}
