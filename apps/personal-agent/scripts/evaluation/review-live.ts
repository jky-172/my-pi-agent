// The two live batches share an append-only cap. Never import this CLI during replay.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openReviewBudget } from "./final-budget.ts";
import { runReviewPublic } from "./final-public.ts";
import { replayReviewSynthetic, runReviewSynthetic } from "./final-synthetic.ts";
import { batchDigests, reviewRoot, verifyReview } from "./review-freeze.ts";

const [batch, confirmation, ...extra] = process.argv.slice(2);
assert(batch === "synthetic" || batch === "public");
assert(confirmation === "--confirm-cumulative-20" && !extra.length);
assert(!existsSync(join(reviewRoot, "checksums.json")), "campaign_sealed");
const frozen = verifyReview();
const root = join(import.meta.dirname, "../../.artifacts/evaluation/flash-review");
if (batch === "public") replayReviewSynthetic(join(root, "synthetic"));
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_siliconflow_key");
const hashes = batchDigests(batch);
const budget = await openReviewBudget(root, batch);
try {
	const record = { batch, freeze: frozen.digest, preparedAt: new Date().toISOString(), hashes };
	writeFileSync(join(root, `${batch}-start.json`), `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
		flush: true,
	});
	const dir = join(root, batch);
	if (batch === "synthetic") await runReviewSynthetic(dir, key, budget.requestForRun);
	else await runReviewPublic(dir, key, budget.requestForRun, join(reviewRoot, "public"));
	assert.deepEqual(batchDigests(batch), hashes);
	assert.deepEqual(verifyReview(), frozen);
} finally {
	console.log(await budget.finish());
}
