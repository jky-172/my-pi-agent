// Run all static arms before projecting the public check. Reuse the same stage logic for offline replay.
import assert from "node:assert/strict";
import type { Lookup } from "../../../src/tools/call-usage.ts";
import { digest } from "../week3/cases.ts";
import type { publicBatch } from "../week3/diagnostics.ts";
import type { Prediction } from "../week3/score.ts";
import type { StaticCase } from "../week3/static.ts";
import { account, type Entry, type Mode, turn } from "./ledger.ts";
import { proposalRequest, proposalResult } from "./proposal.ts";
import { type Choice, judge, type Logs, type Proposal, rankingRequest, readChoice, supplement } from "./ranking.ts";

function stage(
	item: StaticCase,
	p: Proposal,
	entries: Entry[],
	tools: number,
	group: "A" | "C" | "E",
	result: Pick<Prediction, "status" | "reason" | "claims" | "sites" | "decision">,
	logs?: Logs,
) {
	const cost = account(entries, tools);
	return {
		caseId: item.info.caseId,
		group,
		...result,
		...cost,
		phase: logs ? "public" : "static",
		logDigest: logs ? digest(logs) : null,
		proposal: p.checked?.proposal ?? null,
		inputDigest: entries.at(-1)?.request ?? null,
		requestsByStage: entries.map((t) => t.phase),
	};
}

function empty(status: Prediction["status"], reason: string) {
	return { status, reason, decision: "unknown" as const, sites: [], claims: [] };
}

function decode(item: StaticCase, entries: Entry[]) {
	const r = entries.at(-1)?.receipt;
	if (!r?.text) return { choice: null, error: r?.status ?? "absent" };
	try {
		return { choice: readChoice(item, r.text), error: null };
	} catch {
		return { choice: null, error: "invalid_choice" };
	}
}

function output(item: StaticCase, p: Proposal, parsed: { choice: Choice | null; error: string | null }, logs?: Logs) {
	if (!parsed.choice) return empty(parsed.error === "timeout" ? "timeout" : "failed", parsed.error ?? "absent");
	if (logs && parsed.choice.find_call_usage.length) return empty("failed", "tools_disabled");
	return { status: "completed" as const, ...judge(item, p, parsed.choice, logs) };
}

export async function staticTrial(item: StaticCase, mode: Mode) {
	const entries: Entry[] = [];
	const request = proposalRequest(item);
	const receipt = request ? await turn(item, "proposal", request, entries, mode) : null;
	const p = proposalResult(item, receipt?.text ?? null);
	const initialTools = 2;
	const a = stage(
		item,
		p,
		entries,
		initialTools,
		"A",
		!item.info.tsNamed
			? empty("unsupported", "no_ts_named_import")
			: !p.checked
				? empty("failed", p.reason ?? "no_proposal")
				: {
						status: "completed",
						reason: p.sites.length ? "verified_named_import" : "no_verified_named_import",
						decision: p.sites.length ? "risk" : "unknown",
						sites: p.sites,
						claims: p.sites.map((site) => ({
							from: item.info.from,
							to: item.info.to,
							site,
							scope: "static",
							decision: "risk",
							check: `${item.info.caseId}/proposal/${p.checked?.proposal}`,
						})),
					},
	);
	await turn(item, "first", rankingRequest(item, p, []), entries, mode);
	const parsed = decode(item, entries);
	const first = stage(item, p, entries, initialTools, "C", output(item, p, parsed));
	let queries: Lookup[] = [];
	let refused = false;
	if (parsed.choice?.find_call_usage.length) {
		try {
			queries = supplement(item, parsed.choice);
		} catch {
			refused = true;
		}
	}
	const tools = initialTools + (parsed.choice?.find_call_usage.length ?? 0);
	let result = parsed;
	if (queries.length) {
		await turn(item, "follow", rankingRequest(item, p, queries), entries, mode);
		result = decode(item, entries);
		if (result.choice?.find_call_usage.length) result = { choice: null, error: "tools_disabled" };
	}
	const c = stage(item, p, entries, tools, "C", refused ? empty("failed", "lookup_refused") : output(item, p, result));
	return { p, entries, a, first, c, queries, refused, initial: parsed.choice, final: result.choice };
}

export type StaticTrial = Awaited<ReturnType<typeof staticTrial>>;
export async function explanation(
	item: StaticCase,
	state: StaticTrial,
	log: ReturnType<typeof publicBatch>[number]["publication"],
	mode: Mode,
) {
	assert(log.caseId === item.info.caseId && log.log === digest(log.logs), "wrong_log");
	const { p, queries, c } = state;
	const entries = [...state.entries];
	const request = rankingRequest(item, p, queries, log.logs);
	const { logs, check, ...without } = JSON.parse(request.prompt);
	assert.deepEqual(logs, log.logs);
	assert.equal(check, item.info.publicCheck);
	assert.deepEqual(without, JSON.parse(rankingRequest(item, p, queries).prompt), "changed_static_evidence");
	if (c.status !== "completed") {
		return {
			row: stage(item, p, entries, c.tools, "E", empty("not_run", "missing_C"), log.logs),
			choice: null,
			entries,
		};
	}
	await turn(item, "explain", request, entries, mode);
	const decoded = decode(item, entries);
	return {
		row: stage(item, p, entries, c.tools, "E", output(item, p, decoded, log.logs), log.logs),
		choice: decoded.choice,
		entries,
	};
}
