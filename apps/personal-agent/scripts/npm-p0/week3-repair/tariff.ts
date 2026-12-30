// Retrieve only the public price evidence, without API credentials or model traffic.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { base, publish } from "../inputs.ts";
import { hash } from "../projects.ts";

export async function confirmRate() {
	const source = "https://www.siliconflow.cn/pricing";
	const page = await fetch(source, { redirect: "error", signal: AbortSignal.timeout(30000) });
	assert(page.ok, "tariff_http");
	const text = await page.text();
	const pricing = verifyFlashTariff(text);
	const excerpts = Array.from(
		new Set(
			text
				.replaceAll('\\"', '"')
				.match(
					/\{"playgroundName":"zai-org\/GLM-5\.3-Flash","componentCode":"(?:cached-input|input|output)-tokens",[^{}]*?"realTimePriceCnyUnit":"[\d.]+","unitZhCnName":"K tokens"\}/g,
				),
		),
	);
	assert.equal(verifyFlashTariff(excerpts.join("\n")).pricingHash, hash(excerpts.join("\n")));
	const folder = join(base, "week-3/repair");
	if (!existsSync(join(folder, "tariff.json")))
		publish(folder, "tariff.json", { at: new Date().toISOString(), pricing, excerpts });
	console.log(pricing);
}
