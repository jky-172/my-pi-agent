// Count physical attempts across all stages, retaining the full reservation for an unknown charge.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyBudget } from "../week3/protocol.ts";
import { type Budget, limits, reserve } from "../week3-closeout/plan.ts";
import { digest, store } from "../week3-closeout/seal.ts";

type Step = "proposal" | "first" | "lookup" | "explain";
type Receipt = { input: number; output: number; ms: number; raw: string };
export type Attempt = {
	id: string;
	stage: Step;
	at: number;
	input: string;
	reserved: number;
	tools: number;
	receipt: Receipt | null;
};

export function totals(entries: Attempt[], budget: Budget, batch: string) {
	let input = 0,
		output = 0,
		held = 0;
	const steps = entries.map((e, i) => {
		const unit = reserve(budget, batch, e.at) / 96;
		assert.equal(e.reserved, unit, "reservation");
		assert(!i || entries[i - 1].at <= e.at, "time_order");
		assert(e.stage === "explain" || i < 3, "reserve_E");
		assert(e.stage === "explain" || !entries.slice(0, i).some((p) => p.stage === "explain"), "phase");
		assert(e.stage === "lookup" || !e.tools, "tool_phase");
		const r = e.receipt;
		if (!r) {
			assert(i === entries.length - 1, "unsettled");
			held += unit;
			return { requestOutputs: [limits.outputTokens], tools: e.tools, modelMs: 0, microCny: unit };
		}
		assert(Number.isSafeInteger(r.input) && r.input >= 0 && r.input <= budget.maxInputTokens, "input");
		input += r.input;
		output += r.output;
		const microCny = Math.ceil(
			(r.input * budget.inputMicroPerMillion + r.output * budget.outputMicroPerMillion) / 1e6,
		);
		return { requestOutputs: [r.output], tools: e.tools, modelMs: r.ms, microCny };
	});
	const result = verifyBudget(steps, budget.capMicroCny / 24);
	return { ...result, held, estimated: held ? null : result.fee, input, output };
}

export function reserveAttempt(
	entries: Attempt[],
	budget: Budget,
	batch: string,
	caseId: string,
	stage: Step,
	input: string,
	tools: number,
	at: number,
) {
	const before = totals(entries, budget, batch);
	assert(!before.held && before.ms < limits.modelMs, "blocked");
	const reserved = reserve(budget, batch, at) / 96;
	const id = digest(JSON.stringify([batch, caseId, stage, input, entries.length]));
	const pending: Attempt = { id, stage, input, at, reserved, tools, receipt: null };
	totals([...entries, pending], budget, batch);
	return { pending, timeoutMs: limits.modelMs - before.ms };
}

// The slot is independent of stage. Concurrent dispatchers cannot both reserve the last slot.
export function journal(dir: string, budget: Budget, batch: string, caseId: string) {
	const prefix = digest(JSON.stringify([batch, caseId]));
	const path = (i: number, kind: string) => `${prefix}-${i}-${kind}.json`;
	const read = (key: string) => JSON.parse(readFileSync(join(dir, key), "utf8"));
	function history() {
		const entries: Attempt[] = [];
		for (let i = 0; i < limits.requests; i++) {
			const key = path(i, "reserved");
			if (!existsSync(join(dir, key))) break;
			const a: Attempt = read(key);
			const { pending } = reserveAttempt(entries, budget, batch, caseId, a.stage, a.input, a.tools, a.at);
			assert.deepEqual(a, pending, "reserved_drift");
			const file = path(i, "settled");
			if (existsSync(join(dir, file))) {
				const result = read(file);
				assert(result.id === a.id && result.receipt, "receipt_scope");
				a.receipt = result.receipt;
			}
			entries.push(a);
		}
		totals(entries, budget, batch);
		return entries;
	}
	return {
		history,
		start(stage: Step, input: string, tools: number, now: number) {
			const entries = history();
			const next = reserveAttempt(entries, budget, batch, caseId, stage, input, tools, now);
			store(dir, path(entries.length, "reserved"), JSON.stringify(next.pending));
			return next;
		},
		settle(id: string, receipt: Receipt) {
			const entries = history();
			const last = entries.at(-1);
			assert(last && last.id === id, "receipt_scope");
			if (last.receipt) {
				assert.deepEqual(last.receipt, receipt, "receipt_changed");
				return;
			}
			last.receipt = receipt;
			totals(entries, budget, batch);
			store(dir, path(entries.length - 1, "settled"), JSON.stringify({ id, receipt }));
		},
	};
}
