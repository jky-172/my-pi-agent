// A paid proposal sees only one parent and aggregate practice counts. The caller owns the durable reservation.
import assert from "node:assert/strict";
import { flashModel } from "../../../src/agent/model.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { hash } from "../../npm-p0/projects.ts";
import { reserve, send } from "../../npm-p0/week3-explain/transport.ts";
import { type Rule, readRule } from "./rules.ts";

export type ProposalInput = {
	parent: Rule;
	top3: number;
	strict: number;
	positives: number;
	sites: number;
	attempt: number;
	tried: readonly (Rule["bindings"][number] | "order")[];
};

export type ProposalResult =
	| { kind: "settled"; text: string | null; tokens: number; microCny: number; status: string; bodyHash: string | null }
	| { kind: "unsettled"; status: string; bodyHash: string | null };

const system =
	"改进静态依赖调用定位。只输出一条完整 JSON 规则，禁止调用工具、生成代码或附加解释。" +
	"只改 parent 的一个条件，增删一种绑定或切换排序。bindings 按 var、direct、alias 的顺序选取，不重复。" +
	"var 补查唯一初始化的变量，direct 补查直接调用，alias 补查一跳别名。order 选 rank 或同风险内调用优先的 callsFirst。" +
	"先提高正例前三命中 top3/positives，再提高严格位置命中 strict/sites，持平时减少条件，不得误报或丢失原命中。" +
	"tried 列出当前父版已经尝试改动的条件。选择未试过的条件，随尝试序号 attempt 轮换探索。";

const schema = {
	type: "json_schema",
	json_schema: {
		name: "call_rule",
		strict: true,
		schema: {
			type: "object",
			properties: {
				bindings: { type: "array", items: { type: "string", enum: ["var", "direct", "alias"] }, maxItems: 3 },
				order: { type: "string", enum: ["rank", "callsFirst"] },
			},
			required: ["bindings", "order"],
			additionalProperties: false,
		},
	},
};

/** Pin fixed sampling and reserve the same input, reasoning and output ceilings as the Flash transport. */
export const modelPlan = {
	model: flashModel,
	temperature: 0,
	maxTokens: 2048,
	thinkingBudget: 1024,
	retries: 0,
	instructionHash: hash(JSON.stringify({ system, schema })),
	tokens: 65_536 + 32_768 + 2048,
	microCny: reserve("flash"),
} as const;

/** Check the public tariff once, then send at most one model request per reserved proposal. */
export async function openProposer(key: string, timeoutMs: number, request: typeof fetch = fetch) {
	assert(key.trim(), "missing_siliconflow_key");
	assert(timeoutMs >= 1, "expired");
	const response = await request("https://www.siliconflow.cn/pricing", {
		redirect: "error",
		signal: AbortSignal.timeout(Math.min(30_000, Math.floor(timeoutMs))),
	});
	assert(response.ok, "tariff_unavailable");
	const { pricingHash } = verifyFlashTariff(await response.text());
	let ready = true;
	async function propose(
		input: ProposalInput,
		remainingMs: number,
		onSend?: (bodyHash: string) => void,
	): Promise<ProposalResult> {
		assert(ready, "proposal_in_flight_or_unsettled");
		const { top3, strict, positives, sites, attempt } = input;
		// Project the wire fields explicitly so a host score with extra private properties cannot leak.
		for (const n of [top3, strict, positives, sites, attempt]) assert(Number.isSafeInteger(n) && n >= 0);
		assert(top3 <= positives && strict <= sites, "invalid_counts");
		const tried = (["var", "direct", "alias", "order"] as const).filter((field) => input.tried.includes(field));
		const prompt = JSON.stringify({ parent: readRule(input.parent), top3, strict, positives, sites, attempt, tried });
		ready = false;
		// The SDK may spend time preparing the wire body after the host recorded its reservation.
		const deadline = performance.now() + remainingMs;
		const receipt = await send(
			"flash",
			{ system, prompt, schema },
			remainingMs,
			(bodyHash) => {
				onSend?.(bodyHash);
				assert(performance.now() < deadline, "expired");
			},
			{ key, request },
		);
		const { status, bodyHash, usage, microCny, text } = receipt;
		if (!usage) return { kind: "unsettled", status, bodyHash };
		ready = true;
		return { kind: "settled", text, tokens: usage.total, microCny, status, bodyHash };
	}
	return { pricingHash, propose };
}
