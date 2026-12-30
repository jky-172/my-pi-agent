// Only the paid wire receipts are billable. A shadow delivery on the same answer costs nothing.
import assert from "node:assert/strict";
import { cap, models, stages } from "./inputs.ts";
import { allowance, type Ledger } from "./ledger.ts";
import { config } from "./transport.ts";

export function costs({ charges }: Ledger) {
	function tally(set: Ledger["charges"]) {
		let estimatedMicroCny = 0,
			heldMicroCny = 0,
			ms = 0,
			input = 0,
			cached = 0,
			output = 0,
			reasoning = 0,
			confirmed = 0;
		for (const { receipt: r } of set) {
			ms += r.ms;
			if (!r.usage) {
				heldMicroCny += r.microCny;
				continue;
			}
			confirmed++;
			estimatedMicroCny += r.microCny;
			input += r.usage.input;
			cached += r.usage.cachedInput ?? 0;
			output += r.usage.output;
			reasoning += r.usage.reasoning ?? 0;
		}
		return { requests: set.length, confirmed, ms, estimatedMicroCny, heldMicroCny, input, cached, output, reasoning };
	}
	const all = tally(charges);
	const rows = charges.map(({ caseId, stage, model, receipt }, i) => {
		const start = i - (i % 2);
		const account = allowance(charges.slice(0, start), caseId);
		const timeoutMs = Math.min(config(model).requestTimeoutMs, account.timeout);
		assert(
			account.open && charges[start].caseId === caseId && charges[start].stage === stage && model === models[i % 2],
			"unpaired_charge",
		);
		// ms includes timer dispatch and SDK cleanup. Flag overruns, never drop the charge.
		return {
			caseId,
			stage,
			model,
			timeoutMs,
			elapsedOverMs: Math.max(0, receipt.ms - timeoutMs),
			...tally([charges[i]]),
		};
	});
	const byModel = models.map((model) => {
		const subset = charges.filter((c) => c.model === model);
		return {
			model,
			...tally(subset),
			stages: stages.map((stage) => ({ stage, ...tally(subset.filter((c) => c.stage === stage)) })),
		};
	});
	assert(all.estimatedMicroCny + all.heldMicroCny <= cap && all.requests <= 24);
	assert(byModel.every((m) => m.requests <= 12));
	return {
		rows,
		byModel,
		all,
		capMicroCny: cap,
		billedCny: null,
		notes: [
			"按实际请求计费。额外运行 E 的开销为 E 本身。原评分器的跨阶段差值不可用作节省或增量成本。",
			"elapsedOverMs 是回执总耗时超出定时器设定的毫秒数，含 SDK 清理。超时仍计费。",
		],
	};
}
