// The paid path shares a single ledger across all batches. Offline replay never imports this entry.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { replayFlashAgent, runFlashAgent } from "./flash-agent.ts";
import { openFlashBudget } from "./flash-budget.ts";
import { runFlashDiagnostic } from "./flash-diagnostic.ts";
import { replayFlashExtraction, runFlashExtraction } from "./flash-extraction.ts";
import { reconcileContinuation } from "./glm-ledger.ts";
import { verifyEvidence } from "./score.ts";

const [batch, confirmation, ...extra] = process.argv.slice(2);
assert(
	(batch === "agent" || batch === "extraction" || batch === "diagnostic") &&
		confirmation === "--confirm-flash-remaining" &&
		!extra.length,
);
const root = join(import.meta.dirname, "../../.artifacts/evaluation/flash-1216");
assert(
	!existsSync(join(import.meta.dirname, "../../experiments/glm-53-flash/checksums.json")),
	"campaign_already_archived",
);
const parent = join(import.meta.dirname, "../../experiments/glm-53");
verifyEvidence(parent);
const previous = await reconcileContinuation(parent);
assert.equal(previous.budgetUsedMicroCny, 7_906_536);
if (batch !== "agent") replayFlashAgent(join(root, "agent"));
if (batch === "diagnostic") await replayFlashExtraction(join(root, "extraction"));
const key = process.env.SILICONFLOW_API_KEY?.trim();
assert(key, "missing_siliconflow_key");
const budget = await openFlashBudget(root, batch);
try {
	const run = { agent: runFlashAgent, extraction: runFlashExtraction, diagnostic: runFlashDiagnostic }[batch];
	await run(join(root, batch), key, budget.requestForRun);
} finally {
	console.log(await budget.finish());
}
