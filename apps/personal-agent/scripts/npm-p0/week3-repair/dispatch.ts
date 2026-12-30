// Freeze the repair protocol before model traffic. All static arms finish before any public logs are projected.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { lines, type StaticCase, staticBatch } from "../week3/static.ts";
import { send } from "../week3-live/transport.ts";
import { checkPlan, folder, plan, shared } from "./ledger.ts";
import { queryCalls } from "./lookup.ts";
import { rankRequest } from "./ranking.ts";
import { confirmRate } from "./tariff.ts";
import { explain, staticTrial } from "./trial.ts";

const cases = staticBatch("verify");
async function preflight(item: StaticCase) {
	const p = shared(item);
	const calls = item.details.ranked.flatMap((s, i) => (s.kind === "call" ? [i + 1] : []));
	const queries = calls.length ? queryCalls(item, [calls[0]]) : queryCalls(item, []);
	for (const r of [rankRequest(item, p, "first", []), rankRequest(item, p, "rerank", queries)]) {
		const check = await send(r, 10000, () => {}, {
			key: "unused",
			request: async () => new Response("", { status: 400 }),
		});
		assert(check.bodyHash && check.httpStatus === 400, "local_payload_check");
	}
	console.log(item.info.caseId, calls.length, "calls", queries.length, "permission probes");
}

async function runCases<T>(anchor: string, work: (item: StaticCase, index: number) => Promise<T>) {
	const out: T[] = [];
	for (let start = 0; start < cases.length; start += 3) {
		checkPlan(cases, anchor);
		out.push(...(await Promise.all(cases.slice(start, start + 3).map((c, i) => work(c, start + i)))));
	}
	return out;
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "prepare") {
	for (const item of cases) await preflight(item);
	publish(folder, "plan.json", plan(cases));
	console.log(hash(safeRead(folder, "plan.json")));
} else {
	assert(args.length === 2 && args[0] === "dispatch");
	const anchor = args[1];
	checkPlan(cases, anchor);
	assert(!existsSync(join(folder, "predictions.jsonl")), "closed");
	assert(process.env.SILICONFLOW_API_KEY?.trim(), "missing_provider_key");
	await confirmRate();
	const states = await runCases(anchor, (item) => staticTrial(item, "dispatch", anchor));
	storeOnce(folder, "static.jsonl", lines(states));
	const pub = publicBatch(cases, "verify");
	const results = await runCases(anchor, (item, i) =>
		explain(item, states[i], pub[i].publication, "dispatch", anchor),
	);
	storeOnce(folder, "predictions.jsonl", lines(results));
	console.log("sealed", hash(lines(states)), hash(lines(results)));
}
