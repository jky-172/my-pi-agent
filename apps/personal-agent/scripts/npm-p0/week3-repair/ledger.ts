// Bind every paid slot to this six-case plan, its prompt, the earlier receipts and a durable reservation.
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
import { checkGrant, folder as live, type Entry as Prior } from "../week3-live/ledger.ts";
import { proposalRequest, proposalResult } from "../week3-live/proposal.ts";
import { liveDigest } from "../week3-live/replay.ts";
import { type Receipt, type Request, reserveMicroCny, send, verifyReceipt } from "../week3-live/transport.ts";

export const folder = join(dir, "repair");
export const cap = 3300000;
export const limit = 22;
export type Mode = "dispatch" | "replay";
export type Slot = "first" | "control" | "lookup" | "explain";
export type Entry = { slot: Slot; request: string; receipt: Receipt };

function original() {
	const raw = safeRead(live, "checksums.json");
	assert.equal(hash(raw), liveDigest, "old_batch_changed");
	return JSON.parse(raw);
}

/** Only the upstream proposal is eligible for reuse. Never open a previous ranking or verdict here. */
export function shared(item: StaticCase) {
	const request = proposalRequest(item);
	if (!request) return proposalResult(item, null);
	const file = `${item.info.caseId}-proposal.json`;
	const raw = safeRead(live, file);
	assert.equal(hash(raw), original().archive[file], "proposal_changed");
	const entry: Prior = JSON.parse(raw);
	assert(entry.phase === "proposal" && entry.request === digest(request), "wrong_proposal");
	verifyReceipt(entry.receipt);
	assert.equal(entry.receipt.status, "stop");
	const result = proposalResult(item, entry.receipt.text);
	assert(result.checked);
	return result;
}

export function plan(cases: StaticCase[]) {
	const old = original();
	checkGrant(cases, old.grant);
	const tariff = safeRead(live, "tariff.json");
	assert.equal(hash(tariff), old.archive["tariff.json"]);
	const { pricing, excerpts } = JSON.parse(tariff);
	assert.deepEqual({ ...verifyFlashTariff(excerpts.join("\n")), pricingHash: pricing.pricingHash }, pricing);
	const provider = configuration("live");
	assert.equal(provider.modelId, pricing.model);
	assert.deepEqual(
		cases.map((c) => c.info.caseId),
		ids,
	);
	const scope = cases.map((item) => {
		const hasCalls = item.details.ranked.some((s) => s.kind === "call");
		const slots: Slot[] = hasCalls ? ["first", "control", "lookup", "explain"] : ["first", "control", "explain"];
		return { ...item.evidence, proposal: shared(item).checked?.proposal ?? null, slots };
	});
	assert.equal(scope.flatMap((c) => c.slots).length, limit);
	assert(limit * reserveMicroCny <= cap);
	const files = [
		"ledger.ts",
		"trial.ts",
		"dispatch.ts",
		"ranking.ts",
		"lookup.ts",
		"tariff.ts",
		"effects.ts",
		"../week3-live/replay.ts",
		"../../../src/tools/call-usage.ts",
		"../../../src/analysis/execution.ts",
		"../../../src/tools/protocol.ts",
		"../week3/score.ts",
		"../../evaluation/claims.ts",
		"../week3-live/audit.ts",
	];
	const source = Object.fromEntries(files.map((f) => [f, hash(readFileSync(join(import.meta.dirname, f)))]));
	for (const name of [
		"../week3/score.ts",
		"../../evaluation/claims.ts",
		"../../../src/tools/protocol.ts",
		"../../../src/analysis/execution.ts",
	])
		assert.equal(source[name], old.code[name], "old_rules_changed");
	return {
		id: "w3-repair-1",
		liveDigest,
		provider,
		node: process.version,
		quotedTariff: hash(tariff),
		protocol: hash(safeRead(folder, "protocol.md")),
		source,
		scope,
		budget: { ...budget, authorizedMicroCny: cap, requestsTotal: limit, reserveMicroCny },
	};
}
export function checkPlan(cases: StaticCase[], anchor: string) {
	const raw = safeRead(folder, "plan.json");
	assert.equal(hash(raw), anchor, "wrong_grant");
	assert.deepEqual(JSON.parse(raw), plan(cases), "plan_drift");
}

/** The control is a separate experimental arm. The task account still includes every send. */
export function usage(entries: Entry[], tools: number) {
	const steps = entries.map(({ receipt: r }) => ({
		requestOutputs: [r.usage ? r.usage.output - (r.usage.reasoning ?? 0) : budget.outputTokens],
		tools: 0,
		microCny: r.microCny,
		modelMs: r.ms,
	}));
	return verifyBudget(
		[...steps, { requestOutputs: [], tools, microCny: 0, modelMs: 0 }],
		reserveMicroCny * budget.requests,
	);
}

export async function turn(
	item: StaticCase,
	slot: Slot,
	request: Request,
	entries: Entry[],
	mode: Mode,
	anchor: string,
) {
	const { caseId } = item.info;
	const planText = safeRead(folder, "plan.json");
	assert.equal(hash(planText), anchor, "wrong_grant");
	const grant: ReturnType<typeof plan> = JSON.parse(planText);
	const allowed = grant.scope.find((c) => c.caseId === caseId);
	assert(allowed?.slots.includes(slot) && !entries.some((e) => e.slot === slot), "slot_denied");
	const key = `${caseId}-${slot}`;
	const name = `${key}.json`;
	const reservation = `${key}.reserved.json`;
	const input = digest(request);
	const remaining = budget.modelMs - usage(entries, 0).ms;
	const hold = (bodyHash: string, bytes: number) => ({
		anchor,
		caseId,
		slot,
		request: input,
		prior: digest(entries),
		bodyHash,
		bytes,
		reserveMicroCny,
	});
	if (mode === "dispatch" && !existsSync(join(folder, name))) {
		assert(!existsSync(join(folder, reservation)), "unsettled_reservation");
		const receipt = await send(request, remaining - 1000, (bodyHash, bytes) => {
			writeFileSync(join(folder, reservation), JSON.stringify(hold(bodyHash, bytes)), { flag: "wx", flush: true });
		});
		assert(receipt.bodyHash, "not_sent");
		publish(folder, name, { slot, request: input, receipt });
		console.log(key, receipt.status, receipt.httpStatus, receipt.ms, receipt.microCny);
	}
	const entry: Entry = JSON.parse(safeRead(folder, name));
	assert(entry.slot === slot && entry.request === input, "wrong_request");
	const r = entry.receipt;
	verifyReceipt(r);
	assert(r.bodyHash && r.ms <= remaining, "task_limit");
	assert.deepEqual(JSON.parse(safeRead(folder, reservation)), hold(r.bodyHash, r.bytes), "reservation_mismatch");
	entries.push(entry);
	usage(entries, 0);
	return entry;
}
