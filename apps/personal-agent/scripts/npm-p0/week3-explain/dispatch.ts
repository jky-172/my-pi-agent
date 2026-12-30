// Finish both static arms before making any diagnostic log available. Replay takes the same path offline.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { lines, staticBatch } from "../week3/static.ts";
import { check, folder, inputs, plan, wire } from "./inputs.ts";
import { type Ledger, pair } from "./ledger.ts";
import { confirmRate, prices } from "./tariff.ts";

export async function run(mode: "dispatch" | "verify", anchor: string) {
	const cases = staticBatch("verify");
	check(cases, anchor);
	if (mode === "dispatch") {
		assert(process.env.SILICONFLOW_API_KEY?.trim(), "missing_provider_key");
		assert(!existsSync(join(folder, "tariff.json")), "batch_already_opened");
		await confirmRate();
	}
	const tariff = JSON.parse(safeRead(folder, "tariff.json"));
	assert.deepEqual(prices(tariff.excerpts.join("\n")), tariff.quoted);
	const ledger: Ledger = { charges: [], files: [] };
	const records: Awaited<ReturnType<typeof pair>> = [];
	const seal = (file: string) => {
		const data = lines(records);
		if (mode === "dispatch") storeOnce(folder, file, data);
		assert.equal(hash(safeRead(folder, file)), hash(data), "prediction_drift");
	};
	for (const item of cases) records.push(...(await pair(item, undefined, ledger, anchor, mode)));
	seal("static.jsonl");
	check(cases, anchor);
	const pub = publicBatch(cases, "verify");
	for (const [i, item] of cases.entries())
		records.push(...(await pair(item, pub[i].publication.logs, ledger, anchor, mode)));
	seal("predictions.jsonl");
	check(cases, anchor);
	return { cases, pub, records, ledger };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "prepare") {
		const cases = staticBatch("verify");
		for (const item of cases) {
			const { request, flashHash } = inputs(item);
			await wire(request, flashHash);
		}
		publish(folder, "plan.json", plan(cases));
		console.log(hash(safeRead(folder, "plan.json")));
	} else {
		assert(args.length === 2 && args[0] === "dispatch");
		const { ledger } = await run("dispatch", args[1]);
		console.log("sealed", ledger.charges.length, hash(safeRead(folder, "predictions.jsonl")));
	}
}
