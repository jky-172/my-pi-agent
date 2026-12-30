// Count each physical send once, independent of how many contrasts use it.
import assert from "node:assert/strict";
import { reserveMicroCny, verifyReceipt } from "../week3-live/transport.ts";
import { cap, type Entry, limit, usage } from "./ledger.ts";

type Account = { caseId: string; entries: Entry[]; tools: number; control: "independent" | "shared" };
function total(rows: Entry[]) {
	const result = {
		requests: rows.length,
		confirmed: 0,
		input: 0,
		cached: 0,
		output: 0,
		reasoning: 0,
		ms: 0,
		estimatedMicroCny: 0,
		heldMicroCny: 0,
	};
	for (const { receipt: r } of rows) {
		verifyReceipt(r);
		assert(r.bodyHash);
		result.ms += r.ms;
		if (!r.usage) {
			result.heldMicroCny += reserveMicroCny;
			continue;
		}
		result.confirmed++;
		result.input += r.usage.input;
		result.cached += r.usage.cachedInput ?? 0;
		result.output += r.usage.output;
		result.reasoning += r.usage.reasoning ?? 0;
		result.estimatedMicroCny += r.microCny;
	}
	return result;
}

export function costs(accounts: Account[]) {
	assert.equal(new Set(accounts.map((a) => a.caseId)).size, accounts.length, "duplicate_case");
	const controls: Entry[] = [];
	const rows = accounts.map(({ caseId, entries, tools, control }) => {
		assert.equal(new Set(entries.map((r) => r.slot)).size, entries.length, "duplicate_charge");
		const cumulative = usage(entries, tools);
		const all = total(entries);
		assert.equal(all.estimatedMicroCny + all.heldMicroCny, cumulative.fee);
		assert(control === "independent" || !entries.some((e) => e.slot === "lookup"), "shared_lookup");
		const branch = entries.filter((r) => r.slot === "control" && control === "independent");
		controls.push(...branch);
		return {
			caseId,
			tools,
			...all,
			main: total(entries.filter((e) => !branch.includes(e))),
			extraControl: total(branch),
			charges: entries.map(({ slot, receipt: r }) => ({
				slot,
				status: r.status,
				ms: r.ms,
				microCny: r.microCny,
				confirmed: !!r.usage,
			})),
		};
	});
	const entries = accounts.flatMap((a) => a.entries);
	const all = total(entries);
	assert(all.requests <= limit && all.estimatedMicroCny + all.heldMicroCny <= cap, "over_budget");
	const stages = ["first", "control", "lookup", "explain"].map((slot) => ({
		slot,
		...total(entries.filter((e) => e.slot === slot)),
	}));
	return {
		cap,
		limit,
		reserveMicroCny,
		all,
		stages,
		main: total(entries.filter((e) => !controls.includes(e))),
		extraControl: total(controls),
		rows,
	};
}
