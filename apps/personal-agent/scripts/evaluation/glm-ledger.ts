// Reconcile GLM once per HTTP request across interruptions, including the user-reported settlement.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compile, int, obj, opt } from "@earendil-works/pi-schema";
import type { Run } from "./agent-runs.ts";
import type { Observation as BfclRow } from "./bfcl.ts";
import { type Batch, glm, glmMicroCny, glmReserve } from "./budget.ts";
import type { ResponseRecord } from "./extract-request.ts";
import { initialExtraction } from "./glm-initial.ts";
import { sha } from "./inputs.ts";

const batches = ["agent", "extraction", "bfcl", "diagnostic"] as const;
// Only three pinned Agent timeouts have a confirmed prompt size below 4K. All output remains reserved.
const releasedInput = (65_536 - 4_096) * 8;
const tokens = int({ minimum: 0 });
const usage = compile(
	obj({ input: tokens, output: tokens, total: int({ minimum: 1 }), cachedInput: opt(tokens), reasoning: opt(tokens) }),
);
type Observation = {
	id: string;
	attempt: number;
	http: number | null | undefined;
	interrupted: boolean;
	usage: unknown;
	bodySha256?: string;
};
type Receipt = {
	batch: Batch;
	id: string;
	attempt: number;
	usage: NonNullable<ResponseRecord["usage"]> | null;
	partialTokens: number | null;
	estimatedMicroCny: number;
	heldMicroCny: number;
};

/** Verify original reservations and final usage. Never include interrupted streams in the settled token totals. */
export async function reconcileGlm(directory: string) {
	const initial = await initialExtraction(directory);
	assert(initial && initial.prefix.length === 6, "Missing GLM extraction prefix");
	const receipts: Receipt[] = [];
	const extraction = lines<ResponseRecord>(directory, "extraction/attempts.jsonl");
	assert.deepEqual(extraction.slice(0, 6), initial.prefix);
	const samples = extraction.map(single);
	// Only the five original responses and the Execa timeout crossed the wire before the restart.
	const first = segment(join(directory, "interruption"), "extraction", 0, 10, 8_445_952);
	const cost = reconcileSegment(first, samples.slice(0, 5), receipts, "interruption");
	const second = segment(join(directory, "timeout"), "extraction", cost, 5, 3_932_160);
	let spent = cost + reconcileSegment(second, samples.slice(5, 6), receipts, "timeout");
	assert.equal(spent, initial.microCny);
	assert.equal(extraction.length, 10);
	const pending = extraction.slice(6);
	for (const row of pending) {
		assert.deepEqual(
			[row.status, row.reason, row.usage, row.httpStatus, row.candidate],
			["not_run", "budget", null, null, null],
		);
	}
	assert.deepEqual(readdirSync(join(directory, "ledger")).sort(), ["agent", "bfcl"]);
	const agent = agentObservations(directory);
	const agentPlan = segment(directory, "agent", initial.microCny, 48, glmReserve);
	assert.equal(agentPlan.plan.previousMicroCny, spent);
	spent += reconcileSegment(agentPlan, agent, receipts, "agent");
	const releasedAgentInputMicroCny = agent.filter((r) => r.interrupted).length * releasedInput;
	spent -= releasedAgentInputMicroCny;

	const bfcl = bfclObservations(directory);
	const questions = segment(directory, "bfcl", initial.microCny, 20, glmReserve);
	assert.equal(questions.plan.previousMicroCny, spent);
	assert.equal(questions.plan.releasedAgentInputMicroCny, releasedAgentInputMicroCny);
	spent += reconcileSegment(questions, bfcl.sent, receipts, "bfcl");
	assert(spent + glmReserve > 10_000_000, "Unexplained budget stop");
	const notSent = {
		agent: [],
		bfcl: bfcl.notSent,
		extraction: pending.map((r) => r.id),
		diagnostic: extraction.filter((r) => r.id !== "execa").map((r) => r.id),
	};
	const grouped = batches.map((batch) => {
		const items = receipts.filter((r) => r.batch === batch);
		const counts = new Map<string, number>();
		for (const row of items) {
			const next = (counts.get(row.id) ?? 0) + 1;
			assert.equal(row.attempt, next, "Duplicated or missing request");
			assert(next <= (batch === "agent" ? 4 : 1));
			counts.set(row.id, next);
		}
		for (const id of notSent[batch]) {
			assert(!counts.has(id), "Duplicate ID in the continuation plan");
			counts.set(id, 0);
		}
		return { batch, ...summarize(items), notSent: notSent[batch] };
	});
	const arm = (name: string) => summarize(receipts.filter((row) => row.batch === "agent" && row.id.endsWith(name)));
	const totals = summarize(receipts);
	assert.equal(totals.estimatedMicroCny + totals.heldMicroCny, spent);
	assert(totals.requests <= 87 && spent <= 10_000_000);
	return {
		...totals,
		batches: grouped,
		agentArms: { M0: arm("-M0"), M1: arm("-M1") },
		releasedAgentInputMicroCny,
		billedCny: null,
	};
}

/** Check that only unsent inputs resumed, carrying forward the user-reported cost once. */
export async function reconcileContinuation(directory: string) {
	const base = await reconcileGlm(directory);
	assert.equal(base.requests, 53);
	const userReportedMicroCny = 1_430_000;
	const initialMicroCny = userReportedMicroCny + 70_000;
	const root = join(directory, "continuation");
	const entries = new Set(readdirSync(join(root, "ledger")));
	const receipts: Receipt[] = [];
	let budgetUsedMicroCny = initialMicroCny;
	let stopped = false;
	for (const batch of ["bfcl", "extraction", "diagnostic"] as const) {
		if (stopped) break;
		assert(entries.delete(batch), "Missing continuation batch");
		const expected = base.batches.find((b) => b.batch === batch);
		assert(expected);
		const item = segment(root, batch, initialMicroCny, expected.notSent.length, glmReserve);
		assert.deepEqual(
			[item.plan.userReportedMicroCny, item.plan.priorRequests, item.plan.previousMicroCny],
			[userReportedMicroCny, base.requests, budgetUsedMicroCny],
		);
		const rows = continuedRows(directory, batch);
		assert.deepEqual(
			rows.map((r) => r.id),
			expected.notSent,
			"Continuation must exclude every prior send",
		);
		const closed: { stopped: boolean; count: number } = JSON.parse(
			readFileSync(join(item.dir, "closed.json"), "utf8"),
		);
		stopped = closed.stopped;
		if (stopped) {
			assert(closed.count > 0 && closed.count <= rows.length);
			for (const r of rows.splice(closed.count)) assert.deepEqual([r.http, r.usage], [null, null]);
		}
		budgetUsedMicroCny += reconcileSegment(item, rows, receipts, "continuation");
	}
	assert.equal(entries.size, 0, "Unexpected continuation journal");
	const extra = base.batches.map(({ batch, notSent }) => {
		const rows = receipts.filter((r) => r.batch === batch);
		return { batch, ...summarize(rows), notSent: notSent.slice(rows.length) };
	});
	const continuation = { ...summarize(receipts), batches: extra.filter((v) => v.batch !== "agent") };
	assert.equal(budgetUsedMicroCny, initialMicroCny + continuation.estimatedMicroCny + continuation.heldMicroCny);
	assert(budgetUsedMicroCny <= 10_000_000 && base.requests + continuation.requests <= 87);
	return {
		...combine(base, continuation),
		batches: extra.map((next, i) => ({
			...combine(base.batches[i], next),
			batch: next.batch,
			notSent: next.notSent,
		})),
		userReportedMicroCny,
		initialMicroCny,
		accountedMicroCny: userReportedMicroCny + continuation.estimatedMicroCny,
		budgetUsedMicroCny,
		billedCny: null,
		base,
		continuation,
	};
}

function continuedRows(directory: string, batch: Exclude<Batch, "agent">): Observation[] {
	const root = join(directory, "continuation");
	if (batch === "bfcl") {
		const path = "bfcl/observations.jsonl";
		const rows = lines<BfclRow>(root, path);
		assert.deepEqual(rows.slice(0, 13), lines<BfclRow>(directory, path).slice(0, 13));
		const plan = readFileSync(join(directory, "bfcl/expected-runs.json"), "utf8");
		assert.equal(readFileSync(join(root, "bfcl/expected-runs.json"), "utf8"), plan);
		const expected = JSON.parse(plan).rows.slice(13);
		return rows.slice(13).map(({ id, http, output }, i) => {
			assert.equal(id, expected[i].id);
			return {
				id,
				attempt: 1,
				http,
				interrupted: output.status === "unavailable",
				usage: output.usage,
				bodySha256: expected[i].bodySha256,
			};
		});
	}
	const path = join(batch, "attempts.jsonl");
	const rows = lines<ResponseRecord>(root, path);
	if (batch === "diagnostic") return rows.map(single);
	assert.deepEqual(rows.slice(0, 6), lines<ResponseRecord>(directory, path).slice(0, 6));
	assert.equal(
		readFileSync(join(root, "extraction/expected-runs.json"), "utf8"),
		readFileSync(join(directory, "extraction/expected-runs.json"), "utf8"),
	);
	return rows.slice(6).map(single);
}

function lines<T>(directory: string, file: string): T[] {
	return readFileSync(join(directory, file), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

function single(row: ResponseRecord): Observation {
	return { id: row.id, attempt: 1, http: row.httpStatus, interrupted: row.reason === "timeout", usage: row.usage };
}

function agentObservations(directory: string): Observation[] {
	assert.equal(
		sha(readFileSync(join(directory, "agent-live/attempts.jsonl"), "utf8")),
		"0a229b6b7e37dc9d45efbf6763af2f326ea2363151ab65c0a4b3e3b67c4fd006",
	);
	assert.equal(
		sha(readFileSync(join(directory, "ledger/agent/wire.jsonl"), "utf8")),
		"0d185d29bde1d6cc54fb781a099ab403d5611901097686e2c66141dcb7cdb569",
	);
	const rows = lines<Run["attempts"][number]>(directory, "agent-live/attempts.jsonl").map((row) => {
		assert.match(row.runId, /^T[1-6]-M[01]$/);
		assert.equal(row.delivery, "sent");
		assert.equal(row.settlement, row.status === "timeout" ? "unknown" : "settled");
		return {
			id: row.runId,
			attempt: row.number,
			http: row.httpStatus,
			interrupted: row.status === "timeout",
			usage: row.usage,
		};
	});
	const partial = rows.filter((r) => r.interrupted);
	assert.deepEqual(
		partial.map((r) => {
			const u = r.usage;
			assert(usage.check(u) && 2 * u.input <= 4096 && u.output > 0 && u.reasoning === u.output);
			return [r.id, r.attempt, u.input];
		}),
		[
			["T4-M1", 2, 1623],
			["T6-M1", 1, 1542],
			["T6-M0", 3, 1624],
		],
	);
	return rows;
}

function bfclObservations(directory: string) {
	const plan = JSON.parse(readFileSync(join(directory, "bfcl/expected-runs.json"), "utf8"));
	assert.equal(plan.generation.model, glm);
	const rows = lines<BfclRow>(directory, "bfcl/observations.jsonl");
	assert.equal(rows.length, 20);
	const sent: Observation[] = [];
	const notSent: string[] = [];
	for (const [i, { id, http, output }] of rows.entries()) {
		assert.equal(id, plan.rows[i].id);
		if (i >= 13) {
			assert.deepEqual([http, output.status, output.usage], [null, "not_run", null]);
			notSent.push(id);
			continue;
		}
		const interrupted = i === 12;
		assert.equal(output.status, interrupted ? "unavailable" : "ok");
		if (interrupted) assert.deepEqual([id, output.usage], ["irrelevance_225", null]);
		sent.push({
			id,
			attempt: 1,
			http,
			interrupted,
			usage: output.usage,
			bodySha256: plan.rows[i].bodySha256,
		});
	}
	return { sent, notSent };
}

function segment(root: string, batch: Batch, initial: number, requests: number, reserve: number) {
	const dir = join(root, "ledger", batch);
	const plan = JSON.parse(readFileSync(join(dir, "reservation.json"), "utf8"));
	assert.deepEqual(
		[
			plan.batch,
			plan.model,
			plan.source,
			plan.requests,
			plan.reservePerRequestMicroCny,
			plan.outputCap,
			plan.capCny,
			plan.inputPerMillionCny,
			plan.cachedInputPerMillionCny,
			plan.outputPerMillionCny,
		],
		[batch, glm, "https://www.siliconflow.cn/pricing", requests, reserve, 2048, 10, 8, 2, 28],
	);
	assert.match(plan.pricingHash, /^[0-9a-f]{64}$/);
	return { dir, batch, initial, plan, requests, reserve };
}

function reconcileSegment(
	item: ReturnType<typeof segment>,
	rows: Observation[],
	receipts: Receipt[],
	stage: "interruption" | "timeout" | "agent" | "bfcl" | "continuation",
) {
	const { dir, batch, plan, reserve, initial } = item;
	if (stage === "interruption" || stage === "timeout") assert.equal(plan.previousMicroCny, initial);
	const wire = lines<Record<string, unknown>>(dir, "wire.jsonl");
	assert.equal(wire.length, 2 * rows.length);
	assert(rows.length <= item.requests);
	let cost = 0;
	let originallyReserved = 0;
	let stopped = stage !== "agent" && stage !== "continuation";
	for (const [index, row] of rows.entries()) {
		const { id, attempt, http, interrupted } = row;
		const start = wire[2 * index],
			end = wire[2 * index + 1];
		const sequence = index + 1;
		const spent = plan.previousMicroCny + cost;
		assert.deepEqual(
			[start.id, start.attempt, start.sequence, start.kind, start.reserveMicroCny, start.spentBeforeMicroCny],
			[id, attempt, sequence, "reserved", reserve, spent],
		);
		assert(typeof start.bodySha256 === "string" && /^[0-9a-f]{64}$/.test(start.bodySha256));
		if (batch === "bfcl") assert.equal(start.bodySha256, row.bodySha256);
		assert(spent + reserve <= 10_000_000, "GLM reservation exceeds 10 CNY");
		if (stage === "continuation" && end.kind === "unknown") {
			assert.equal(sequence, rows.length, "Unknown cost must stop the batch");
			assert(http === 200 || http === null);
			stopped = true;
		} else assert.equal(http, 200);
		const u = row.usage;
		if (u != null) assert(usage.check(u) && u.input + u.output === u.total);
		if (interrupted || (stage === "continuation" && stopped)) {
			const held = stopped ? { kind: "unknown" } : { kind: "timeout", microCny: reserve };
			assert.deepEqual(end, { id, attempt, sequence, ...held, usage: null });
			receipts.push({
				batch,
				id,
				attempt,
				usage: null,
				partialTokens: u?.total ?? null,
				estimatedMicroCny: 0,
				heldMicroCny: batch === "agent" ? reserve - releasedInput : reserve,
			});
			cost += reserve;
			originallyReserved += reserve;
			continue;
		}
		assert(u);
		const estimated = glmMicroCny(u);
		// initialExtraction pins both copies of the fifth usage. Its original guard counted reasoning as visible output.
		const corrected = stage === "interruption" && index === 4;
		const microCny = corrected ? reserve : estimated;
		assert.deepEqual(end, {
			id,
			attempt,
			sequence,
			kind: corrected ? "unconfirmed" : "settled",
			status: http,
			usage: u,
			mismatch: false,
			modelSeen: true,
			microCny,
		});
		receipts.push({
			batch,
			id,
			attempt,
			usage: u,
			partialTokens: null,
			estimatedMicroCny: estimated,
			heldMicroCny: 0,
		});
		cost += estimated;
		originallyReserved += microCny;
	}
	if (stage === "continuation" && !stopped && rows.length < item.requests) {
		// A headroom refusal happens before the next reservation or HTTP call.
		assert(plan.previousMicroCny + cost + reserve > 10_000_000, "Unexplained missing requests");
		stopped = true;
	}
	assert.deepEqual(JSON.parse(readFileSync(join(dir, "closed.json"), "utf8")), {
		stopped,
		count: rows.length,
		model: glm,
		microCny: originallyReserved,
		...(initial > 0 && { initialMicroCny: initial }),
	});
	return cost;
}

function summarize(rows: Receipt[]) {
	const sum = (measure: (row: Receipt) => number) => rows.reduce((n, r) => n + measure(r), 0);
	const interrupted = rows.filter((r) => !r.usage);
	const observedPartialTokens = sum((r) => r.partialTokens ?? 0);
	return {
		requests: rows.length,
		knownRequests: rows.length - interrupted.length,
		input: sum((r) => r.usage?.input ?? 0),
		cachedInput: sum((r) => r.usage?.cachedInput ?? 0),
		output: sum((r) => r.usage?.output ?? 0),
		reasoning: sum((r) => r.usage?.reasoning ?? 0),
		knownTokens: sum((r) => r.usage?.total ?? 0),
		estimatedMicroCny: sum((r) => r.estimatedMicroCny),
		heldMicroCny: sum((r) => r.heldMicroCny),
		partialTokens: interrupted.some((r) => r.partialTokens === null) ? null : observedPartialTokens,
		observedPartialTokens,
		interrupted: interrupted.map(({ batch, id, attempt, partialTokens }) => ({ batch, id, attempt, partialTokens })),
	};
}

function combine(previous: ReturnType<typeof summarize>, additional: ReturnType<typeof summarize>) {
	// Prior holds are superseded by the user's settlement. Prior stream gaps remain unknown.
	const combined = { ...additional };
	for (const key of [
		"requests",
		"knownRequests",
		"input",
		"cachedInput",
		"output",
		"reasoning",
		"knownTokens",
		"estimatedMicroCny",
		"observedPartialTokens",
	] as const) {
		combined[key] += previous[key];
	}
	combined.interrupted = [...previous.interrupted, ...additional.interrupted];
	combined.partialTokens = combined.interrupted.some((r) => r.partialTokens === null)
		? null
		: combined.observedPartialTokens;
	return combined;
}
