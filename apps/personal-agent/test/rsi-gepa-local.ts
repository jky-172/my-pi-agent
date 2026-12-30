// Use the production interpreter in tests. The simulated isolation and costs never enter a development archive.
import assert from "node:assert/strict";
import type { Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { probe } from "../scripts/rsi/gepa-funsearch/measure.ts";
import { wallMs } from "../scripts/rsi/gepa-funsearch/pilot.ts";
import { predict, readControl } from "../scripts/rsi/gepa-funsearch/predictor.ts";
import { unpack } from "../scripts/rsi/gepa-funsearch/rules.ts";

export const evaluate: Evaluate = async (rule, inputs, ms, accept) => {
	assert(ms > 0 && ms <= wallMs);
	const control = readControl(JSON.stringify({ dataset: "multi", rule }));
	let count = 0;
	for (const input of inputs) {
		const row = unpack(predict(JSON.stringify(input), control), "primary");
		if (!accept(row, count++)) break;
	}
	return {
		count,
		isolation: probe,
		wallMs: 1,
		cpuUs: 10,
		peakKiB: 5,
		samples: 1,
		runtimeBytes: 1,
		workerBytes: 1,
		peak: { hostKiB: 2, linuxKiB: 5, totalKiB: 7 },
	};
};
