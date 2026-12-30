// Paid entry point for this sealed cohort only. No resampling, fallback model or retries.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dispatchHoldout } from "./dispatch.ts";
import { verifyFreeze } from "./freeze.ts";
import { ledgerDir, root } from "./host-lock.ts";

assert.deepEqual(process.argv.slice(2), ["--confirm-cumulative-20"]);
assert(!existsSync(join(root, "wire.jsonl")) && !existsSync(join(root, "results.json")), "already_archived");
const { digest, samples, node } = verifyFreeze();
assert.equal(process.version, node);
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_model_key");
const run = await dispatchHoldout(ledgerDir, samples, key, digest, {
	concurrency: 6,
	onProgress(summary) {
		if (summary.remaining % 10 === 0) console.log(new Date().toISOString(), summary);
	},
});
console.log({ budget: run.budget, stop: run.stop });
if (run.budget.requests !== samples.length) process.exitCode = 1;
