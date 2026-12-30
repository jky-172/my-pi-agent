// The two live batches share an append-only cap. Never import this CLI during replay.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openLinesBudget } from "../evaluation/final-budget.ts";
import { runLinesPublic } from "../evaluation/final-public.ts";
import { replayLinesSynthetic, runLinesSynthetic } from "../evaluation/final-synthetic.ts";
import { batchDigests } from "../evaluation/review-freeze.ts";
import { linesRoot, verifyLines } from "./freeze.ts";

const [batch, confirmation, ...extra] = process.argv.slice(2);
assert(batch === "synthetic" || batch === "public");
assert(confirmation === "--confirm-cumulative-20" && !extra.length);
assert(!existsSync(join(linesRoot, "checksums.json")), "campaign_sealed");
const frozen = verifyLines();
const root = join(import.meta.dirname, "../../.artifacts/evaluation/flash-lines");
const projects = join(linesRoot, "synthetic-input");
if (batch === "public") replayLinesSynthetic(join(root, "synthetic"), projects);
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_siliconflow_key");
const hashes = batchDigests(batch, linesRoot);
const budget = await openLinesBudget(root, batch);
try {
	const record = { batch, freeze: frozen.digest, preparedAt: new Date().toISOString(), hashes };
	writeFileSync(join(root, `${batch}-start.json`), `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
		flush: true,
	});
	const dir = join(root, batch);
	if (batch === "synthetic") await runLinesSynthetic(dir, key, budget.requestForRun, projects);
	else await runLinesPublic(dir, key, budget.requestForRun, join(linesRoot, "public"));
	assert.deepEqual(batchDigests(batch, linesRoot), hashes);
	assert.deepEqual(verifyLines(), frozen);
} finally {
	console.log(await budget.finish());
}
