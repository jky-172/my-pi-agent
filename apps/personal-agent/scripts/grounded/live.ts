// The two live batches share an append-only cap. Never import this CLI during replay.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openGroundedBudget } from "../evaluation/final-budget.ts";
import { runGroundedPublic } from "../evaluation/final-public.ts";
import { replayGroundedSynthetic, runGroundedSynthetic } from "../evaluation/final-synthetic.ts";
import { batchDigests } from "../evaluation/review-freeze.ts";
import { groundedRoot, verifyGrounded } from "./freeze.ts";

const [batch, confirmation, ...extra] = process.argv.slice(2);
assert(batch === "synthetic" || batch === "public");
assert(confirmation === "--confirm-cumulative-20" && !extra.length);
assert(!existsSync(join(groundedRoot, "checksums.json")), "campaign_sealed");
const frozen = verifyGrounded();
const root = join(import.meta.dirname, "../../.artifacts/evaluation/flash-grounded");
const projects = join(groundedRoot, "synthetic-input");
if (batch === "public") replayGroundedSynthetic(join(root, "synthetic"), projects);
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_siliconflow_key");
const hashes = batchDigests(batch, groundedRoot);
const budget = await openGroundedBudget(root, batch);
try {
	const record = { batch, freeze: frozen.digest, preparedAt: new Date().toISOString(), hashes };
	writeFileSync(join(root, `${batch}-start.json`), `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
		flush: true,
	});
	const dir = join(root, batch);
	if (batch === "synthetic") await runGroundedSynthetic(dir, key, budget.requestForRun, projects);
	else await runGroundedPublic(dir, key, budget.requestForRun, join(groundedRoot, "public"));
	assert.deepEqual(batchDigests(batch, groundedRoot), hashes);
	assert.deepEqual(verifyGrounded(), frozen);
} finally {
	console.log(await budget.finish());
}
