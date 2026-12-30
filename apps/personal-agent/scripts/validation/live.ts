// The two live batches share an append-only cap. Never import this CLI during replay.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openValidationBudget } from "../evaluation/final-budget.ts";
import { runValidationPublic } from "../evaluation/final-public.ts";
import { replayValidationSynthetic, runValidationSynthetic } from "../evaluation/final-synthetic.ts";
import { batchDigests } from "../evaluation/review-freeze.ts";
import { validationRoot, verifyValidation } from "./freeze.ts";

const [batch, confirmation, ...extra] = process.argv.slice(2);
assert(batch === "synthetic" || batch === "public");
assert(confirmation === "--confirm-cumulative-20" && !extra.length);
assert(!existsSync(join(validationRoot, "checksums.json")), "campaign_sealed");
const frozen = verifyValidation();
const root = join(import.meta.dirname, "../../.artifacts/evaluation/flash-validation");
const projects = join(validationRoot, "synthetic-input");
if (batch === "public") replayValidationSynthetic(join(root, "synthetic"), projects);
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_siliconflow_key");
const hashes = batchDigests(batch, validationRoot);
const budget = await openValidationBudget(root, batch);
try {
	const record = { batch, freeze: frozen.digest, preparedAt: new Date().toISOString(), hashes };
	writeFileSync(join(root, `${batch}-start.json`), `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
		flush: true,
	});
	const dir = join(root, batch);
	if (batch === "synthetic") await runValidationSynthetic(dir, key, budget.requestForRun, projects);
	else await runValidationPublic(dir, key, budget.requestForRun, join(validationRoot, "public"));
	assert.deepEqual(batchDigests(batch, validationRoot), hashes);
	assert.deepEqual(verifyValidation(), frozen);
} finally {
	console.log(await budget.finish());
}
