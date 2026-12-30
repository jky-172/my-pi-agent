// Only this view may present model prose. The scorer always receives the original verified structure.
import type { Prediction } from "../week3/score.ts";
import type { StaticCase } from "../week3/static.ts";
import type { Logs, Proposal } from "../week3-live/ranking.ts";
import { parseRank, type RepairChoice, verifyRank } from "../week3-repair/ranking.ts";
import { checkExplanation } from "./consistency.ts";
import type { Receipt } from "./transport.ts";

export function deliver(item: StaticCase, p: Proposal, choice: RepairChoice, logs?: Logs) {
	const verified = verifyRank(item, p, choice, logs);
	const check = checkExplanation(item, p, choice, logs);
	const accepted = !verified.reason.startsWith("unsupported");
	const show = accepted && check.status === "consistent";
	return {
		verified,
		check,
		accepted,
		display: {
			decision: verified.decision,
			sites: verified.sites,
			claims: verified.claims,
			explanation: show ? choice.explanation : null,
			notice: show
				? null
				: accepted
					? "解释与证据需复核，仅展示已核验的结构化结果。"
					: "结构化回答未通过核验，已隐藏模型解释。",
		},
	};
}

export function evaluate(item: StaticCase, p: Proposal, receipt: Receipt | null, logs?: Logs) {
	const row: Prediction = {
		caseId: item.info.caseId,
		group: logs ? "E" : "C",
		status: !receipt ? "not_run" : receipt.status === "timeout" ? "timeout" : "failed",
		reason: receipt?.status ?? "budget_stop",
		decision: "unknown",
		claims: [],
		sites: [],
		ms: receipt?.ms ?? 0,
		microCny: receipt?.microCny ?? 0,
	};
	let choice: RepairChoice | null = null;
	if (receipt?.text) {
		try {
			choice = parseRank(item, logs ? "explain" : "rerank", receipt.text);
		} catch {
			row.reason = "invalid_choice";
		}
	}
	if (!choice) return { row, choice, accepted: false, check: null, display: null };
	const { verified, ...delivery } = deliver(item, p, choice, logs);
	Object.assign(row, verified, { status: "completed" });
	return { row, choice, ...delivery };
}
