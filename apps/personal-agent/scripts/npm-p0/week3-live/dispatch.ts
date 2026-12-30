// Make a new live batch once. Never read the scoring inventory or use an earlier model decision.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { lines, staticBatch } from "../week3/static.ts";
import { checkGrant, folder, plan } from "./ledger.ts";
import { proposalRequest, proposalResult } from "./proposal.ts";
import { rankingRequest } from "./ranking.ts";
import { send } from "./transport.ts";
import { explanation, staticTrial } from "./trial.ts";

const cases = staticBatch("verify");
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "prepare") {
	for (const item of cases) {
		const p = proposalResult(item, null);
		for (const req of [proposalRequest(item), rankingRequest(item, p, [])]) {
			if (!req) continue;
			const trial = await send(req, 10000, () => {}, {
				key: "unused",
				request: async () => new Response(null, { status: 400 }),
			});
			assert(trial.bodyHash && trial.httpStatus === 400, "local_payload_check");
			console.log(item.info.caseId, trial.bytes);
		}
	}
	publish(folder, "plan.json", plan(cases));
	console.log(hash(safeRead(folder, "plan.json")));
} else {
	assert(args.length === 2 && args[0] === "dispatch");
	const anchor = args[1];
	checkGrant(cases, anchor);
	assert(!existsSync(join(folder, "predictions.jsonl")), "batch_closed");
	assert(process.env.SILICONFLOW_API_KEY?.trim(), "missing_provider_key");
	const trials = [];
	for (const item of cases) {
		checkGrant(cases, anchor);
		trials.push(await staticTrial(item, "dispatch"));
	}
	storeOnce(folder, "static.jsonl", lines(trials));
	const pub = publicBatch(cases, "verify");
	const rows = [];
	for (const [i, item] of cases.entries()) {
		checkGrant(cases, anchor);
		const result = await explanation(item, trials[i], pub[i].publication, "dispatch");
		rows.push(result);
	}
	storeOnce(folder, "predictions.jsonl", lines(rows));
	console.log("sealed", hash(safeRead(folder, "static.jsonl")), hash(safeRead(folder, "predictions.jsonl")));
}
