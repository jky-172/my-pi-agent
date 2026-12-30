// Claim one priced campaign after reconstructing every outbound request without credentials.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { reserve, send } from "../week3-explain/transport.ts";
import { encode } from "../week3-transfer/dispatch.ts";
import { prepare } from "./cases.ts";
import { frozen, root } from "./source.ts";

export const live = join(root, "live");

export { encode } from "../week3-transfer/dispatch.ts";

export async function planned(anchor: string) {
	const raw = safeRead(root, "wire.json");
	assert.equal(hash(raw), anchor, "plan_changed");
	const result = await prepare();
	assert.equal(hash(encode(result.manifest)), anchor, "preflight_changed");
	return result;
}

async function tariff() {
	const response = await fetch("https://www.siliconflow.cn/pricing", {
		redirect: "error",
		signal: AbortSignal.timeout(30000),
	});
	assert(response.ok, "tariff_http");
	const text = await response.text();
	const rates = verifyFlashTariff(text);
	const excerpts = Array.from(
		new Set(
			text
				.replaceAll('\\"', '"')
				.match(
					/\{"playgroundName":"zai-org\/GLM-5\.3-Flash","componentCode":"(?:cached-input|input|output)-tokens",[^{}]*?"realTimePriceCnyUnit":"[\d.]+","unitZhCnName":"K tokens"\}/g,
				),
		),
	);
	const quoted = verifyFlashTariff(excerpts.join("\n"));
	assert.deepEqual({ ...quoted, pricingHash: hash(text) }, rates);
	return { at: new Date().toISOString(), pageHash: hash(text), quoted, excerpts };
}

async function run(anchor: string) {
	assert(!existsSync(live), "campaign_closed");
	const { slots, manifest } = await planned(anchor);
	const { capMicroCny } = frozen();
	assert(process.env.SILICONFLOW_API_KEY?.trim(), "missing_key");
	const price = await tariff();
	mkdirSync(live);
	const record = (name: string, data: unknown) =>
		writeFileSync(join(live, name), encode(data), { flag: "wx", flush: true });
	record("tariff.json", price);
	let spent = 0,
		attempts = 0;
	for (const [i, { id, request }] of slots.entries()) {
		const expected = manifest.requests[i];
		const hold = reserve("flash");
		assert(spent + hold <= capMicroCny);
		const receipt = await send("flash", request, 120000, (body, bytes) => {
			assert.equal(body, expected.body);
			assert.equal(bytes, expected.bytes);
			record(`${id}.reserve.json`, { anchor, expected, hold, spent });
			attempts++;
		});
		spent += receipt.microCny;
		record(`${id}.json`, receipt);
		console.log(i + 1, receipt.status, receipt.httpStatus, spent);
		if (!receipt.usage || receipt.microCny > hold) break;
	}
	record("closed.json", { anchor, attempts, spent });
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "prepare") {
		const { manifest } = await prepare();
		const raw = encode(manifest);
		storeOnce(root, "wire.json", raw);
		console.log(
			hash(raw),
			manifest.sources.map((s) => s.pool),
			manifest.requests.map((r) => r.bytes),
		);
	} else {
		assert(args.length === 2 && args[0] === "send");
		await run(args[1]);
	}
}
