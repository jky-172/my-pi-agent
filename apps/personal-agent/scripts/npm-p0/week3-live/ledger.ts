// A single-use reservation per case and stage survives restarts, even when a stream never settles.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { publish } from "../inputs.ts";
import { configuration, hash } from "../projects.ts";
import { digest, dir, ids } from "../week3/cases.ts";
import { budget, verifyBudget } from "../week3/protocol.ts";
import type { StaticCase } from "../week3/static.ts";
import { type Receipt, type Request, reserveMicroCny, send, verifyReceipt } from "./transport.ts";

export const folder = join(dir, "live");
export const cap = 3600000;
export type Phase = "proposal" | "first" | "follow" | "explain";
export type Mode = "dispatch" | "replay";
export type Entry = { phase: Phase; request: string; receipt: Receipt };
export function plan(cases: StaticCase[]) {
	const raw = safeRead(folder, "tariff.json");
	const { pricing, excerpts } = JSON.parse(raw);
	assert.deepEqual({ ...verifyFlashTariff(excerpts.join("\n")), pricingHash: pricing.pricingHash }, pricing);
	const config = configuration("live");
	assert(
		config.modelId === pricing.model &&
			config.maxToolCalls === budget.tools &&
			config.maxModelAttempts === 4 &&
			config.maxOutputTokens === 2048 &&
			config.taskTimeoutMs === 300000,
	);
	assert.equal(
		hash(safeRead(dir, "static-seal.json")),
		"8aa3bc80d7994553fd108356906c636b84c31e928829fb94b5f7c39064c58b71",
	);
	assert.deepEqual(
		cases.map((c) => c.info.caseId),
		ids,
	);
	assert(reserveMicroCny * budget.requests * ids.length <= cap);
	const files = [
		"ledger.ts",
		"trial.ts",
		"ranking.ts",
		"transport.ts",
		"proposal.ts",
		"dispatch.ts",
		"../week3/protocol.ts",
		"../week3/model.ts",
		"../week3/static.ts",
		"../week3/cases.ts",
		"../week3/diagnostics.ts",
		"../projects.ts",
		"../../../src/agent/model.ts",
		"../../../src/agent/candidate-payload.ts",
		"../../../src/agent/line-evidence.ts",
		"../../../src/agent/verification.ts",
		"../../../src/agent/context.ts",
		"../../../src/agent/release-review.ts",
		"../../../src/tools/call-usage.ts",
		"../../evaluation/flash-budget.ts",
		"../../evaluation/budget.ts",
	];
	return {
		id: "w3-live-1",
		provider: config,
		tariff: hash(raw),
		rules: hash(safeRead(folder, "protocol.md")),
		staticSeal: hash(safeRead(dir, "static-seal.json")),
		source: Object.fromEntries(files.map((f) => [f, hash(readFileSync(join(import.meta.dirname, f)))])),
		scope: cases.map((c) => c.evidence),
		budget: { ...budget, authorizedMicroCny: cap, requestsTotal: 24, reserveMicroCny },
		node: process.version,
	};
}

export function checkGrant(cases: StaticCase[], anchor: string) {
	assert.equal(hash(safeRead(folder, "plan.json")), anchor, "grant_changed");
	assert.deepEqual(JSON.parse(safeRead(folder, "plan.json")), plan(cases), "grant_scope");
}

export function account(entries: Entry[], tools: number) {
	const steps = entries.map(({ receipt: r }) => ({
		requestOutputs: r.bodyHash ? [r.usage ? r.usage.output - (r.usage.reasoning ?? 0) : budget.outputTokens] : [],
		tools: 0,
		microCny: r.microCny,
		modelMs: r.ms,
	}));
	const usage = verifyBudget(
		[...steps, { requestOutputs: [], tools, microCny: 0, modelMs: 0 }],
		reserveMicroCny * budget.requests,
	);
	return {
		ms: usage.ms,
		microCny: usage.fee,
		tools,
		requests: usage.requests,
		unconfirmed: entries.filter((e) => e.receipt.bodyHash && !e.receipt.usage).length,
	};
}

export async function turn(item: StaticCase, phase: Phase, request: Request, entries: Entry[], mode: Mode) {
	const { caseId } = item.info;
	const key = `${caseId}-${phase}`;
	const name = `${key}.json`;
	const reservation = `${key}.reserved.json`;
	const input = digest(request);
	const spent = account(entries, 0);
	assert(entries.length < 4 && !entries.some((r) => r.phase === phase), "duplicate_stage");
	const remaining = budget.modelMs - spent.ms;
	const hold = (bodyHash: string, bytes: number) => ({
		caseId,
		phase,
		request: input,
		bodyHash,
		bytes,
		reserveMicroCny,
		prior: digest(entries),
	});
	if (mode === "dispatch" && !existsSync(join(folder, name))) {
		assert(!existsSync(join(folder, reservation)), "unsettled_reservation");
		const receipt = await send(request, Math.max(0, remaining - 1000), (bodyHash, bytes) => {
			writeFileSync(join(folder, reservation), JSON.stringify(hold(bodyHash, bytes)), { flag: "wx", flush: true });
		});
		assert(receipt.status !== "not_sent", "not_sent");
		publish(folder, name, { phase, request: input, receipt });
		console.log(key, receipt.status, receipt.httpStatus, receipt.ms, receipt.microCny);
		assert(receipt.usage, "pause_unconfirmed_charge");
	}
	const entry: Entry = JSON.parse(safeRead(folder, name));
	assert(entry.request === input && entry.phase === phase, "request_drift");
	const r = entry.receipt;
	verifyReceipt(r);
	assert(r.bodyHash && r.ms <= remaining, "task_limit");
	assert.deepEqual(JSON.parse(safeRead(folder, reservation)), hold(r.bodyHash, r.bytes), "reservation_mismatch");
	entries.push(entry);
	account(entries, 0);
	return r;
}
