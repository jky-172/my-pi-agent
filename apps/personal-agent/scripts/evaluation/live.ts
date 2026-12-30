// Explicit opt-in, separate output roots and an independent provider ledger. Never imported by offline scoring.
import assert from "node:assert/strict";
import { join } from "node:path";
import { runAgentLive } from "./agent.ts";
import { runBfcl } from "./bfcl.ts";
import { glm, openBudget } from "./budget.ts";
import { runDiagnostic } from "./diagnostic.ts";
import { runExtraction } from "./extraction.ts";
import { initialExtraction, settledCampaign } from "./glm-initial.ts";

const [batch, original, confirmation, resume, ...more] = process.argv.slice(2);
const modelId = confirmation === "--confirm-glm-5.3-10-cny" ? glm : "Qwen/Qwen3-8B";
const continuing = resume === "--continue-53-settled" && modelId === glm && batch !== "agent";
assert(
	(batch === "agent" || batch === "extraction" || batch === "bfcl" || batch === "diagnostic") &&
		original &&
		(resume === undefined || continuing) &&
		(confirmation === "--confirm-free-only" || modelId === glm) &&
		!more.length,
	"Specify batch, new campaign root and --confirm-free-only or --confirm-glm-5.3-10-cny",
);
const key = process.env.SILICONFLOW_API_KEY ?? "";
assert(key.trim(), "missing_siliconflow_key");
const resumed = continuing ? await settledCampaign(original) : undefined;
const root = resumed ? join(original, "continuation") : original;
const initial = resumed ?? (modelId === glm ? await initialExtraction(root) : undefined);
const ledger = await openBudget(batch, join(root, "ledger"), fetch, modelId, initial);
try {
	switch (batch) {
		case "diagnostic":
			await runDiagnostic(root, key, ledger.requestForRun, modelId, resumed?.settled.priorRequests);
			break;
		case "agent":
			await runAgentLive(join(root, "agent-live"), key, ledger.requestForRun, modelId !== glm, modelId);
			break;
		case "extraction":
			await runExtraction(join(root, batch), {
				key,
				requestForRun: ledger.requestForRun,
				modelId,
				prefix: initial?.prefix,
			});
			break;
		case "bfcl":
			await runBfcl(join(root, batch), key, ledger.requestForRun, modelId, resumed?.bfclPrefix);
			break;
	}
} finally {
	const summary = await ledger.finish();
	console.log(batch, summary);
	if (summary.stopped) process.exitCode = 1;
}
