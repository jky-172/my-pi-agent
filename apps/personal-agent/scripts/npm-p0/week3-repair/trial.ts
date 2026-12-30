// Run a matched pair of independent second rankings, then add only the public check and its log.
import assert from "node:assert/strict";
import type { Lookup } from "../../../src/tools/call-usage.ts";
import { digest, ids } from "../week3/cases.ts";
import type { publicBatch } from "../week3/diagnostics.ts";
import type { Prediction } from "../week3/score.ts";
import type { StaticCase } from "../week3/static.ts";
import type { Logs, Proposal } from "../week3-live/ranking.ts";
import type { Request } from "../week3-live/transport.ts";
import { type Entry, type Mode, shared, turn, usage } from "./ledger.ts";
import { queryCalls } from "./lookup.ts";
import { parseRank, type RepairChoice, rankRequest, verifyRank } from "./ranking.ts";

type Step = { row: Prediction; choice: RepairChoice | null };
type Trial = Awaited<ReturnType<typeof staticTrial>>;

function absent(item: StaticCase, group: "C" | "E", status: Prediction["status"], reason: string): Prediction {
	return {
		caseId: item.info.caseId,
		group,
		status,
		reason,
		decision: "unknown",
		claims: [],
		sites: [],
		ms: 0,
		microCny: 0,
	};
}

// Control and treatment share the first send, but neither should inherit the other's cost.
function observe(item: StaticCase, p: Proposal, branch: Entry[], logs?: Logs): Step {
	const end = branch.at(-1);
	assert(end);
	const { slot, receipt } = end;
	const group = logs ? "E" : "C";
	const stage = logs ? "explain" : slot === "first" ? "first" : "rerank";
	const { ms, fee } = usage(branch, 0);
	let choice: RepairChoice | null = null;
	let reason = receipt.status;
	if (receipt.text) {
		try {
			choice = parseRank(item, stage, receipt.text);
		} catch (error) {
			reason =
				error instanceof assert.AssertionError && error.message === "duplicate_symbol"
					? "duplicate_symbol"
					: "invalid_choice";
		}
	}
	const result: Prediction = choice
		? { ...absent(item, group, "completed", ""), ...verifyRank(item, p, choice, logs) }
		: absent(item, group, reason === "timeout" ? "timeout" : "failed", reason);
	return { row: { ...result, ms, microCny: fee }, choice };
}

export function assertContrast(control: Request, treated: Request, queries: Lookup[]) {
	assert.equal(treated.system, control.system);
	assert.deepEqual(treated.schema, control.schema);
	const { lookups, ...rest } = JSON.parse(treated.prompt);
	const { lookups: empty, ...original } = JSON.parse(control.prompt);
	assert.deepEqual(empty, []);
	assert.equal(lookups.length, queries.length);
	assert.deepEqual(rest, original, "unmatched_rerank");
}

export async function staticTrial(item: StaticCase, mode: Mode, anchor: string) {
	const p = shared(item);
	const entries: Entry[] = [];
	const firstEntry = await turn(item, "first", rankRequest(item, p, "first", []), entries, mode, anchor);
	const first = observe(item, p, [firstEntry]);
	const selectors = first.choice?.find_call_usage ?? [];
	let queries: Lookup[] = [];
	let refused = false;
	try {
		queries = queryCalls(item, selectors);
	} catch {
		refused = true;
	}
	const controlRequest = rankRequest(item, p, "rerank", []);
	const lookupRequest = rankRequest(item, p, "rerank", queries);
	assertContrast(controlRequest, lookupRequest, queries);
	// Alternate the order in the frozen list to avoid always putting the same arm first.
	const runControl = () => turn(item, "control", controlRequest, entries, mode, anchor);
	const runLookup = () => turn(item, "lookup", lookupRequest, entries, mode, anchor);
	const lookupFirst = ids.indexOf(item.info.caseId) % 2 === 0;
	let lookup: Entry | undefined;
	if (queries.length && lookupFirst) lookup = await runLookup();
	const controlEntry = await runControl();
	if (queries.length && !lookupFirst) lookup = await runLookup();
	const control = observe(item, p, [firstEntry, controlEntry]);
	const hasCalls = item.details.ranked.some((r) => r.kind === "call");
	assert(!queries.length || hasCalls);
	let final = lookup ? observe(item, p, [firstEntry, lookup]) : control;
	if (refused || (hasCalls && !lookup)) {
		final = {
			choice: null,
			row: {
				...absent(item, "C", "failed", refused ? "lookup_refused" : "invalid_selector"),
				ms: first.row.ms,
				microCny: first.row.microCny,
			},
		};
	}
	const tools = 2 + selectors.length;
	return {
		caseId: item.info.caseId,
		proposal: p.checked?.proposal ?? null,
		first,
		control,
		queries,
		refused,
		final,
		entries,
		tools,
		account: usage(entries, tools),
	};
}

export async function explain(
	item: StaticCase,
	t: Trial,
	publication: ReturnType<typeof publicBatch>[number]["publication"],
	mode: Mode,
	anchor: string,
) {
	const { caseId, logs, log } = publication;
	assert(caseId === t.caseId && caseId === item.info.caseId && digest(logs) === log, "wrong_log");
	const p = shared(item);
	const entries = [...t.entries];
	const c = rankRequest(item, p, "rerank", t.queries);
	const e = rankRequest(item, p, "explain", t.queries, logs);
	assert.deepEqual(
		e,
		{ ...c, prompt: JSON.stringify({ ...JSON.parse(c.prompt), logs, check: item.info.publicCheck }) },
		"unmatched_public",
	);
	let result: Step = {
		choice: null,
		row: { ...absent(item, "E", "not_run", "missing_C"), ms: t.final.row.ms, microCny: t.final.row.microCny },
	};
	if (t.final.row.status === "completed") {
		await turn(item, "explain", e, entries, mode, anchor);
		const path = entries.filter((r) => r.slot !== "control" || !t.queries.length);
		result = observe(item, p, path, logs);
	}
	return { caseId, log, ...result, entries, account: usage(entries, t.tools) };
}
