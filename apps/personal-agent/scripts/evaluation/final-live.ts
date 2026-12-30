// Explicit paid entry for the final campaign. Every batch shares one budget and cannot be reopened.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFinalAgent } from "./final-agent.ts";
import { openFinalBudget } from "./final-budget.ts";
import { digestFile, finalArchive, verifyFreeze } from "./final-freeze.ts";
import { runFinalPublic } from "./final-public.ts";
import { runSynthetic } from "./final-synthetic.ts";

const [batch, confirmation, ...extra] = process.argv.slice(2);
assert(batch === "agent" || batch === "synthetic" || batch === "public");
assert(confirmation === "--confirm-cumulative-20" && !extra.length);
assert(!existsSync(join(finalArchive, "checksums.json")), "campaign_sealed");
const freeze = verifyFreeze();
assert.equal(freeze.previousMicroCny, 8610702);
assert.equal(freeze.capMicroCny, 20_000_000);
const root = join(import.meta.dirname, "../../.artifacts/evaluation/flash-final");
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_siliconflow_key");
const budget = await openFinalBudget(root, batch);
try {
	const sources = Object.fromEntries(
		["freeze", "budget", batch].map((name) => {
			const file = `final-${name}.ts`;
			return [file, digestFile(join(import.meta.dirname, file))];
		}),
	);
	const record = { batch, freeze: freeze.digest, preparedAt: new Date().toISOString(), sources };
	writeFileSync(join(root, `${batch}-start.json`), `${JSON.stringify(record, null, 2)}\n`, {
		flag: "wx",
		flush: true,
	});
	const run = { agent: runFinalAgent, synthetic: runSynthetic, public: runFinalPublic }[batch];
	await run(join(root, batch), key, budget.requestForRun);
} finally {
	console.log(await budget.finish());
}
