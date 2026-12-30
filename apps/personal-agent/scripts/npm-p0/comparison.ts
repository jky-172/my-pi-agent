// The paid grant applies once per full client and only to the pre-review seal.
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { tokenTotals } from "../../src/agent/budget.ts";
import {
	type Rejection,
	type ReviewInput,
	type ReviewState,
	requestView,
	reviewLocations,
	startReview,
	system,
} from "../../src/agent/location-review.ts";
import { scriptedModel } from "../../src/agent/model.ts";
import { requireManualSession, withAgent } from "../../src/runtime/startup.ts";
import { checkPool, inspectQuery, lookup, validateChoice } from "../../src/tools/call-usage.ts";
import { safeRead } from "../../src/tools/project.ts";
import type { ToolContext } from "../../src/tools/protocol.ts";
import { glmReserve } from "../evaluation/budget.ts";
import { publish } from "./inputs.ts";
import { configuration, type Grant, hash, type Mode } from "./projects.ts";
import { type Analysis, checksums, staticNames, verifyStatic } from "./static.ts";
import { simulateRecovery } from "./tool-recovery.ts";
import { liveRuntime } from "./transport.ts";

const authorization = {
	closed: true,
	id: "study",
	seal: "227c7d1b7e2f57f875e6c413931a383ea2dbce525d692085fd98e67ed27124e5",
	capMicroCny: 600000,
};
const reviews = defineDocFamily<{ state?: ReviewState }, null>({
	kind: "personal.location-review",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({}),
	checkpointWhen: () => false,
});
export function evidence(a: Analysis): ReviewInput {
	const { ctx, locations, api, projectId } = a;
	assert(api);
	const { ranked, gaps, snapshot } = locations;
	const pool = {
		projectId,
		parent: ctx.input.projectSnapshotRef,
		packageName: ctx.input.packageName,
		ranked,
		snapshot,
		gaps,
	};
	checkPool(ctx, pool);
	return {
		pool,
		locked: api.before.version,
		target: api.after.version,
		changes: api.entries.flatMap(({ entry, mode, changes }) => changes.map((c) => ({ entry, mode, ...c }))),
	};
}

function faux(input: ReviewInput) {
	const { ranked, packageName } = input.pool;
	const ids = ranked.slice(0, 3).map((l) => l.id);
	const example = ranked.find((l) => l.kind === "call");
	assert(example);
	const query = { packageName, exportName: example.members[0] ?? example.exportName, importPath: example.entry };
	return scriptedModel([
		fauxAssistantMessage(JSON.stringify({ ids: ids.toReversed() })),
		fauxAssistantMessage([fauxToolCall("find_call_usage", query)], { stopReason: "toolUse" }),
		fauxAssistantMessage(JSON.stringify({ ids })),
	]);
}

export function describe(a: Analysis, state: ReviewState) {
	const input = evidence(a);
	const { pool } = input;
	const { same, final, queries, journal, config } = state;
	const { attempts } = journal;
	assert.deepEqual(journal.facts.scope, {
		ownerId: a.ctx.input.ownerId,
		projectId: a.projectId,
		projectSnapshotRef: pool.parent,
		packageName: pool.packageName,
		targetVersion: input.target,
		source: a.ctx.input.source,
	});
	assert(attempts.length <= config.maxModelAttempts && queries.length + 2 <= config.maxToolCalls);
	if (same) validateChoice({ ids: same }, pool);
	if (final) validateChoice({ ids: final }, pool);
	assert((final && same && !state.stop) || (!final && state.stop), "incomplete_review");
	for (const [i, q] of queries.entries()) {
		assert(q.attempt > 1 && q.attempt < config.maxModelAttempts && q.attempt <= attempts.length);
		assert(q.attempt >= (queries[i - 1]?.attempt ?? 0));
		assert.equal(attempts[q.attempt - 1].status, "toolUse");
		assert.deepEqual(
			q,
			lookup(q.query, a.ctx, pool, queries.slice(0, i), q.attempt, config.maxToolCalls - 2 - i),
			"query_mismatch",
		);
	}
	const views = [];
	let sameSeen = false;
	let estimate = 0;
	for (const [i, t] of attempts.entries()) {
		assert.equal(t.number, i + 1);
		const view = requestView(
			input,
			{
				...state,
				same: sameSeen ? same : undefined,
				queries: queries.filter((q) => q.attempt < t.number),
				journal: { ...journal, attempts: attempts.slice(0, i) },
			},
			Date.parse(t.startedAt),
		);
		assert.equal(Buffer.byteLength(view.prompt), t.inputBytes, "prompt_changed");
		views.push(view);
		if (t.status === "toolUse") assert(view.canQuery || state.stop === "tools_disabled");
		if (t.status === "stop") sameSeen = true;
		if (t.usage) {
			const { input, output, total, cachedInput = 0 } = t.usage;
			assert(total === input + output && input >= cachedInput && cachedInput >= 0 && output >= 0);
			estimate += Math.ceil(((input - cachedInput) * 80 + cachedInput * 23 + output * 280) / 100);
		}
	}
	if (state.turns) verifyToolAudit(input, state, views);
	if (final) assert(attempts.filter((t) => t.status === "stop").length === 2 && attempts.at(-1)?.status === "stop");
	const top = a.locations.top;
	const compare = (from: string[], to: string[]) => ({
		added: to.filter((id) => !from.includes(id)),
		lost: from.filter((id) => !to.includes(id)),
	});
	const all = pool.ranked.map((l) => l.id);
	const tokens = tokenTotals(attempts);
	return {
		runId: state.runId,
		system,
		views,
		top,
		same: same ?? null,
		final: final ?? null,
		stop: state.stop ?? null,
		samePool: same ? compare(top, same) : null,
		afterLookup: same && final ? compare(same, final) : null,
		overall: final ? compare(top, final) : null,
		pool: compare(all, [...new Set([...all, ...queries.flatMap((q) => q.ids)])]),
		queryCount: queries.length,
		executions: queries.filter((q) => !q.reused).length,
		attempts: attempts.length,
		tokens,
		estimatedMicroCny: tokens.known ? estimate : null,
		elapsedMs: state.elapsedMs,
	};
}

function verifyToolAudit(input: ReviewInput, state: ReviewState, views: ReturnType<typeof requestView>[]) {
	const { turns, denied, queries, config } = state;
	assert(turns && denied && turns.length === views.length, "missing_audit");
	let remaining = config.maxToolCalls - 2;
	let failures = 0;
	const knownReasons: Rejection["reason"][] = [
		"unknown_tool",
		"invalid_parameters",
		"host_override",
		"package_mismatch",
		"unknown_entry",
		"execution_failed",
		"tool_budget_exhausted",
		"tools_disabled",
	];
	for (const [i, turn] of turns.entries()) {
		const { canQuery, prompt } = views[i];
		assert.equal(turn.attempt, i + 1);
		assert.equal(turn.canQuery, canQuery);
		assert.equal(turn.promptDigest, hash(prompt), "prompt_mismatch");
		const refused: Rejection[] = denied.filter((d) => d.attempt === turn.attempt);
		const accepted = queries.filter((q) => q.attempt === turn.attempt);
		assert.equal(turn.proposed, refused.length + accepted.length, "proposal_count");
		if (!canQuery) assert.equal(accepted.length, 0);
		let ordinal = 0;
		for (const [index, d] of refused.entries()) {
			assert.deepEqual(denied[failures++], d, "denial_order");
			assert(Number.isInteger(d.ordinal) && d.ordinal > ordinal && d.ordinal <= turn.proposed, "denial_position");
			ordinal = d.ordinal;
			assert.equal(d.slotsBefore, remaining - (ordinal - 1 - index), "denial_budget");
			assert.match(d.argumentDigest, /^[a-f0-9]{64}$/);
			assert.match(d.nameDigest, /^[a-f0-9]{64}$/);
			assert(knownReasons.includes(d.reason), "denial_reason");
			assert.equal(d.tool, d.nameDigest === hash("find_call_usage") ? "find_call_usage" : "unregistered");
			assert.equal(d.reason === "tools_disabled", !canQuery);
			if (canQuery) assert.equal(d.reason === "unknown_tool", d.tool === "unregistered");
			if (d.reason === "tool_budget_exhausted") assert.equal(d.slotsBefore, 0);
			if (d.query) {
				assert.equal(inspectQuery(d.query, input.pool).kind, "ok");
				assert.equal(hash(JSON.stringify(d.query)), d.argumentDigest, "denial_digest");
				if (canQuery && d.tool === "find_call_usage")
					assert.equal(d.reason, d.slotsBefore === 0 ? "tool_budget_exhausted" : "execution_failed");
			}
		}
		remaining -= accepted.length;
		assert(remaining >= 0, "tool_budget_exhausted");
	}
	assert.equal(failures, denied.length);
}

export async function performReview(
	root: string,
	dir: string,
	runId: string,
	seal: string,
	mode: Mode,
	input: Parameters<typeof reviewLocations>[0],
	ctx: ToolContext,
) {
	checkPool(ctx, input.pool);
	const name = `${runId}.json`;
	const config = configuration(mode);
	const workspace = join(root, runId);
	if (existsSync(join(dir, name))) return;
	const result = await withAgent(workspace, async (host) => {
		await requireManualSession(host.harness);
		const saved = await host.harness.snapshot(reviews, runId, context);
		const state = saved?.state ? structuredClone(saved.state) : startReview(ctx, runId, seal, config);
		assert.equal(state.seal, seal);
		assert.equal(state.runId, runId);
		assert.deepEqual(state.config, config);
		const log = (e: object) =>
			appendFileSync(join(workspace, "wire.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`, {
				flush: true,
			});
		if (!state.stop && !state.final) {
			const priorSends =
				mode === "live" && existsSync(join(workspace, "wire.jsonl"))
					? safeRead(workspace, "wire.jsonl")
							.trim()
							.split("\n")
							.filter((line) => JSON.parse(line).kind === "provider_send").length
					: 0;
			const runtime = mode === "live" ? await liveRuntime(log, config, priorSends) : faux(input);
			await reviewLocations(input, state, ctx, runtime, async () => {
				await host.harness.commit(async (tx) => {
					const doc = await tx.doc(reviews, runId, null);
					checkPool(ctx, input.pool);
					assert.equal(doc.state?.revision ?? 0, state.revision, "stale_review");
					doc.state = structuredClone({ ...state, revision: state.revision + 1 });
				}, context);
				state.revision++;
			});
		}
		const wire =
			mode === "live"
				? safeRead(workspace, "wire.jsonl")
						.trim()
						.split("\n")
						.map((line) => JSON.parse(line))
				: [];
		return { state, wire };
	});
	checkPool(ctx, input.pool);
	publish(dir, name, result);
}

export type Wire = {
	kind: string;
	reserveMicroCny?: number;
	sha256?: string;
	status?: number;
	capMicroCny?: number;
	model?: string;
	pricingHash?: string;
	inputPerMillionCny?: number;
	cachedInputPerMillionCny?: number;
	outputPerMillionCny?: number;
};
function reconstruct(dir: string, runId: string, seal: string, mode: Mode, a: Analysis) {
	const { state, wire }: { state: ReviewState; wire: Wire[] } = JSON.parse(safeRead(dir, `${runId}.json`));
	assert.equal(state.runId, runId);
	assert.equal(state.seal, seal);
	assert.deepEqual(state.config, configuration(mode));
	const result = describe(a, state);
	if (mode === "live") {
		assert.deepEqual(
			state.replies?.map((r) => {
				assert.equal(state.journal.attempts[r.attempt - 1]?.status, "stop");
				return validateChoice(JSON.parse(r.text), evidence(a).pool);
			}) ?? [],
			[state.same, state.final].filter(Boolean),
			"reply_mismatch",
		);
		const tariff = wire.find((e) => e.kind === "tariff");
		assert(tariff && tariff.model === state.config.modelId && tariff.capMicroCny === authorization.capMicroCny);
		assert.deepEqual(
			[tariff.inputPerMillionCny, tariff.cachedInputPerMillionCny, tariff.outputPerMillionCny],
			[0.8, 0.23, 2.8],
		);
		assert.match(tariff.pricingHash ?? "", /^[a-f0-9]{64}$/);
		const sent = wire.filter((e) => e.kind === "provider_send");
		assert.equal(sent.length, state.journal.attempts.filter((t) => t.delivery === "sent").length);
		assert(sent.length <= 4 && sent.every((e) => e.reserveMicroCny === Math.ceil(glmReserve / 10)));
		assert.deepEqual(
			wire.filter((e) => e.kind === "provider_response").map((e) => e.status),
			state.journal.attempts.flatMap((t) => (t.httpStatus ? [t.httpStatus] : [])),
		);
	} else assert(!wire.length && !result.tokens.known);
	return result;
}

export async function compareClients(
	root: string,
	dir: string,
	id: string,
	allowed: Grant[],
	action: "faux" | "live" | "verify",
) {
	const { inputs, results } = await verifyStatic(dir, id, allowed);
	const seal = hash(safeRead(dir, "seal.json"));
	const rows = [];
	const names = [
		...staticNames,
		"seal.json",
		...inputs.flatMap((i) => [i.locked, i.target, i.source].flatMap((r) => (r ? [`snapshots/${r}.json`] : []))),
	];
	if (action === "live") assert(!authorization.closed, "paid_run_closed");
	if (action !== "faux") {
		assert.equal(id, authorization.id);
		assert.equal(seal, authorization.seal);
		assert.equal(results.filter((a) => a.api).length, 2);
		assert(4 * Math.ceil(glmReserve / 10) <= authorization.capMicroCny);
	}
	for (const a of results) {
		const row = { projectId: a.projectId, top: a.locations.top, packageEvidence: !!a.api, execution: "not_run" };
		if (!a.api) {
			rows.push({ ...row, packageEvidence: false as const, reason: "excerpt" });
			continue;
		}
		const runs = [];
		for (const mode of ["faux", "live"] as const) {
			if (mode === "live" && action === "faux") break;
			const runId = `api-${id}-${mode}-${a.projectId}`;
			if (action === mode) await performReview(root, dir, runId, seal, mode, evidence(a), a.ctx);
			names.push(`${runId}.json`);
			const summary = reconstruct(dir, runId, seal, mode, a);
			if (mode === "faux") assert(summary.final && summary.queryCount === 1, "faux_failed");
			runs.push(summary);
		}
		rows.push({ ...row, packageEvidence: true as const, runs });
	}
	const comparison = { id, seal, version: "location-review-1", rows };
	if (action === "faux") publish(dir, "faux.json", comparison);
	else {
		assert.deepEqual(
			JSON.parse(safeRead(dir, "faux.json")),
			{ ...comparison, rows: rows.map((r) => (r.packageEvidence ? { ...r, runs: r.runs.slice(0, 1) } : r)) },
			"faux_mismatch",
		);
		names.push("comparison.json", "faux.json");
		const summaries = checksums(
			dir,
			names.filter((n) => n !== "comparison.json"),
		);
		if (action === "live") {
			publish(dir, "comparison.json", comparison);
			publish(dir, "checksums.json", { ...summaries, ...checksums(dir, ["comparison.json"]) });
		} else {
			assert.deepEqual(JSON.parse(safeRead(dir, "comparison.json")), comparison, "comparison_mismatch");
			assert.deepEqual(JSON.parse(safeRead(dir, "checksums.json")), checksums(dir, names), "digest_mismatch");
		}
	}
	return rows.map((r, i) => {
		const a = results[i];
		const sites = (ids: string[] | null) =>
			ids?.map((id) => {
				const l = a.locations.ranked.find((location) => location.id === id);
				assert(l);
				return `${l.file}:${l.line}:${l.column} ${l.kind} ${l.localName}${l.members.map((m) => `.${m}`).join("")}`;
			}) ?? null;
		const c = r.packageEvidence ? r.runs.at(-1) : undefined;
		return {
			projectId: r.projectId,
			status: action,
			releaseCount: a.release.refs.length,
			execution: r.execution,
			api:
				a.api?.entries.map((e) => ({
					entry: e.entry,
					mode: e.mode,
					before: e.before.target,
					after: e.after.target,
					changes: e.changes,
				})) ?? null,
			gaps: a.locations.gaps,
			locations: a.locations.ranked.length,
			staticTop: sites(r.top),
			review: c
				? {
						id: c.runId,
						same: sites(c.same),
						final: sites(c.final),
						stop: c.stop,
						queries: c.queryCount,
						attempts: c.attempts,
						tokens: c.tokens.total,
					}
				: null,
		};
	});
}

// Independent, single-client grant. The original study remains closed and read-only.
const recovery = {
	runId: "api-setup-go-review-2",
	projectId: "setup-go",
	parentHash: "12f6913c5476d865cbd44b30cf74222a54387010875293f2809626e75bd5f995",
	closed: true,
};

export async function retestReview(
	root: string,
	parent: string,
	dir: string,
	allowed: Grant[],
	action: "simulate" | "live" | "verify",
) {
	const { runId, projectId, parentHash } = recovery;
	assert.equal(hash(safeRead(parent, "checksums.json")), parentHash, "parent_digest");
	const original = await compareClients(root, parent, authorization.id, allowed, "verify");
	const before = original.find((row) => row.projectId === projectId)?.review;
	assert(before && before.stop === "invalid_tool");
	const { results } = await verifyStatic(parent, authorization.id, allowed);
	const a = results.find((item) => item.projectId === projectId);
	assert(a);
	const seal = hash(safeRead(parent, "seal.json"));
	const input = evidence(a);
	const { state: previous }: { state: ReviewState } = JSON.parse(safeRead(parent, `${before.id}.json`));
	const simulated = await simulateRecovery(input, a.ctx, previous);
	if (action === "simulate") {
		publish(dir, "offline.json", simulated);
		return { before, scenarios: simulated.scenarios.map((s) => s.injected) };
	}
	assert.deepEqual(JSON.parse(safeRead(dir, "offline.json")), simulated, "simulation_mismatch");
	if (action === "live") {
		assert(!recovery.closed, "paid_run_closed");
		assert.equal(configuration("live").maxModelAttempts, 4);
		assert(4 * Math.ceil(glmReserve / 10) <= 600000);
		await performReview(root, dir, runId, seal, "live", evidence(a), a.ctx);
	}
	const after = reconstruct(dir, runId, seal, "live", a);
	const file = `${runId}.json`;
	const { state }: { state: ReviewState } = JSON.parse(safeRead(dir, file));
	assert(state.turns && state.denied, "missing_audit");
	const sites = (ids: string[] | null) =>
		ids?.map((id) => {
			const l = input.pool.ranked.find((l) => l.id === id);
			assert(l);
			return { id, kind: l.kind, members: l.members, evidenceRef: l.evidenceRef };
		}) ?? null;
	const comparison = {
		version: "location-review-2",
		parentHash,
		seal,
		projectId,
		snapshot: input.pool.snapshot,
		before,
		after,
		turns: state.turns,
		denied: state.denied,
		staticTop: sites(after.top),
		same: sites(after.same),
		final: sites(after.final),
	};
	if (action === "live") publish(dir, "comparison.json", comparison);
	else assert.deepEqual(JSON.parse(safeRead(dir, "comparison.json")), comparison, "comparison_mismatch");
	const sums = checksums(dir, ["offline.json", file, "comparison.json"]);
	if (action === "live") publish(dir, "checksums.json", sums);
	else assert.deepEqual(JSON.parse(safeRead(dir, "checksums.json")), sums, "digest_mismatch");
	return { ...comparison, after: { ...after, views: undefined, system: undefined } };
}
