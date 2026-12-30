// Verify both prices on the same public page; replay requires just the six archived price records.
import assert from "node:assert/strict";
import { verifyGlmTariff } from "../../evaluation/budget.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { folder } from "./inputs.ts";

export function prices(text: string) {
	return { flash: verifyFlashTariff(text), glm: verifyGlmTariff(text) };
}

export async function confirmRate() {
	const response = await fetch("https://www.siliconflow.cn/pricing", {
		redirect: "error",
		signal: AbortSignal.timeout(30000),
	});
	assert(response.ok, "tariff_http");
	const text = await response.text();
	const rates = prices(text);
	const excerpts = Array.from(
		new Set(
			text
				.replaceAll('\\"', '"')
				.match(
					/\{"playgroundName":"zai-org\/GLM-5\.3(?:-Flash)?","componentCode":"(?:cached-input|input|output)-tokens",[^{}]*?"realTimePriceCnyUnit":"[\d.]+","unitZhCnName":"K tokens"\}/g,
				),
		),
	);
	const quoted = prices(excerpts.join("\n"));
	for (const model of ["flash", "glm"] as const)
		assert.deepEqual({ ...quoted[model], pricingHash: hash(text) }, rates[model]);
	publish(folder, "tariff.json", { at: new Date().toISOString(), pageHash: hash(text), quoted, excerpts });
	console.log(quoted);
}
