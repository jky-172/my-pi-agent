// The one location retest has its own authorization, transcript and ledger. Never project trial logs into the prompt.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tokenTotals } from "../../src/agent/budget.ts";
import {
	evidenceReview,
	explainLocations,
	type ReleaseLine,
	releaseSymbols,
} from "../../src/agent/location-evidence.ts";
import type { ReviewState } from "../../src/agent/location-review.ts";
import { taskContext } from "../../src/analysis/execution.ts";
import { readRelease, verifyReleaseOrigin } from "../../src/tools/fetch-release-range.ts";
import { safeRead } from "../../src/tools/project.ts";
import { authorize, type Prepared } from "./ab-plan.ts";
import { dir } from "./close-paired.ts";
import { performReview, type Wire } from "./comparison.ts";
import { base } from "./inputs.ts";
import { closeGrant, configuration, type Grant, hash, permissions } from "./projects.ts";
import type { Run } from "./session.ts";

const retest = {
	id: "proof-setup-go",
	closed: true,
	capMicroCny: 600000,
	attempts: 4,
	receipt: "967acd547a2be63aa86e478bc275c1665dcbe9b5f4641a9f0affbd55d45a024b",
};
export const closeDigest = "59d3549976d931ec0c6d9bcc58463c41a95f5ce20880b11ce359baa986513cbc";

// Only use a validated parent, never a path or release URL supplied by a model.
export function reviewSource(p: Prepared) {
	const { grant, origin, api, release, ranked, gaps, from, to, input: source } = p.prediction;
	assert(origin && api && release);
	const folder =
		origin.id === closeGrant.analysisId ? join(dir, "retry/live", origin.id) : join(base, "days-3-5/faux", origin.id);
	assert.equal(hash(safeRead(folder, "checksums.json")), origin.parentDigest);
	const { binding }: Run = JSON.parse(safeRead(folder, "run.json"));
	assert.deepEqual(binding.grant, grant);
	assert.equal(binding.input.projectSnapshotRef, origin.projectSnapshotRef);
	const ctx = taskContext(folder, binding.input, permissions(binding.input));
	const { projectId, packageName } = grant;
	const lines: ReleaseLine[] = [];
	const symbols = new Set(
		ranked
			.flatMap((l) => (l.members.length ? l.members : [l.exportName]))
			.filter((s) => s !== "default" && s !== "*"),
	);
	for (const { snapshotRef: ref, version, releaseId } of release.refs) {
		const note = readRelease(folder, ref);
		verifyReleaseOrigin(note);
		assert(note.sourceType === "real" && note.packageName === packageName && note.release.releaseId === releaseId);
		const body = note.release.rawBody ?? "";
		for (const [i, text] of body.split(/\r\n?|\n/).entries()) {
			if (releaseSymbols(text).some((t) => symbols.has(t))) lines.push({ ref, version, line: i + 1, text });
		}
	}
	const input = evidenceReview(
		{
			pool: {
				projectId,
				packageName,
				parent: origin.projectSnapshotRef,
				snapshot: ranked[0]?.snapshot ?? source,
				ranked,
				gaps,
			},
			locked: from,
			target: to,
			changes: api.entries.flatMap(({ entry, mode, changes }) => changes.map((c) => ({ entry, mode, ...c }))),
		},
		lines,
	);
	return { input, ctx };
}

type Event = Wire & { at: string; bytes?: number; reserve?: number };
export function reviewCost(state: ReviewState, wire: Event[]) {
	const config = configuration("live");
	assert.deepEqual(state.config, config, "model_conflict");
	const { attempts } = state.journal;
	const sent = wire.filter((e) => e.kind === "provider_send");
	const received = wire.filter((e) => e.kind === "provider_response");
	const tariffs = wire.filter((e) => e.kind === "tariff");
	assert(tariffs.length && sent.length <= retest.attempts && attempts.length <= retest.attempts, "request_cap");
	const reserve = 149914;
	for (const t of tariffs) {
		assert(t.model === config.modelId && t.capMicroCny === retest.capMicroCny && t.reserve === reserve);
		assert.deepEqual(
			[t.inputPerMillionCny, t.cachedInputPerMillionCny, t.outputPerMillionCny],
			[0.8, 0.23, 2.8],
			"tariff_conflict",
		);
		assert.match(t.pricingHash ?? "", /^[a-f0-9]{64}$/);
	}
	for (const e of sent) {
		assert(
			e.reserveMicroCny === reserve && e.bytes && e.bytes <= 32768 && Date.parse(e.at) >= Date.parse(tariffs[0].at),
		);
		assert.match(e.sha256 ?? "", /^[a-f0-9]{64}$/);
	}
	const known = attempts.filter((t) => t.delivery === "sent");
	for (const { usage } of attempts) {
		if (!usage) continue;
		const { input, output, total, cachedInput = 0, reasoning = 0 } = usage;
		assert(
			[input, output, total, cachedInput, reasoning].every((n) => Number.isSafeInteger(n) && n >= 0) &&
				total > 0 &&
				input + output === total &&
				cachedInput <= input &&
				reasoning <= output &&
				output <= 2048,
			"invalid_usage",
		);
	}
	const interrupted = attempts.filter((t) => t.status === "unknown");
	assert(known.length <= sent.length && sent.length <= known.length + interrupted.length, "send_mismatch");
	assert(received.length <= sent.length);
	if (!interrupted.length)
		assert.deepEqual(
			received.map((e) => e.status),
			attempts.flatMap((t) => (t.httpStatus ? [t.httpStatus] : [])),
			"response_mismatch",
		);
	const tokens = tokenTotals(attempts);
	const cached = attempts.reduce((sum, t) => sum + (t.usage?.cachedInput ?? 0), 0);
	assert(cached >= 0 && cached <= (tokens.input ?? 0));
	const confirmed =
		sent.length > 0 &&
		known.length === attempts.length &&
		!tokens.missing &&
		received.length === sent.length &&
		received.every((e) => e.status === 200);
	const estimatedCny =
		confirmed && tokens.input !== null && tokens.output !== null
			? ((tokens.input - cached) * 0.8 + cached * 0.23 + tokens.output * 2.8) / 1e6
			: null;
	assert(
		sent.length * reserve <= retest.capMicroCny &&
			(estimatedCny === null || estimatedCny <= retest.capMicroCny / 1e6),
	);
	return {
		model: config.modelId,
		confirmed,
		requests: sent.length,
		tools: state.queries.length,
		tokens,
		cached,
		estimatedCny,
		reservedMicroCny: sent.length * reserve,
		capMicroCny: retest.capMicroCny,
		elapsedMs: state.elapsedMs,
	};
}

export async function rankReview(
	p: Prepared,
	root: string,
	folder: string,
	allowed: Grant[],
	command: "analyze" | "resume" | "replay",
) {
	const { task, grant } = p.prediction;
	authorize(task, allowed);
	if (!p.prediction.origin) return null;
	const { input, ctx } = reviewSource(p);
	const baseline = explainLocations(input, ctx);
	if (task !== closeGrant.analysisId) return { baseline, choice: baseline, receipt: null };
	assert.equal(hash(safeRead(dir, "checksums.json")), closeDigest, "untrusted_parent");
	const { id } = retest;
	assert.equal(id, `proof-${grant.projectId}`);
	const name = `${id}.json`;
	const seal = hash(JSON.stringify({ id, closeDigest, grant, input }));
	if (!existsSync(join(folder, name))) {
		assert(command !== "replay" && !retest.closed, "paid_task_closed");
		assert(command === "analyze" || existsSync(join(root, id, "wire.jsonl")), "unknown_run");
		assert(input.lines.length > 0 && input.pool.ranked.length > 0);
		await performReview(root, folder, id, seal, "live", input, ctx);
	}
	authorize(task, allowed);
	const raw = safeRead(folder, name);
	if (retest.closed) assert.equal(hash(raw), retest.receipt, "receipt_changed");
	const { state, wire }: { state: ReviewState; wire: Event[] } = JSON.parse(raw);
	assert.equal(state.runId, id);
	assert.equal(state.seal, seal, "input_mismatch");
	const cost = reviewCost(state, wire);
	const choice = explainLocations(input, ctx, state);
	return {
		baseline,
		choice,
		receipt: {
			name,
			sha256: hash(raw),
			seal,
			cost,
			first: state.same ?? [],
			queries: state.queries,
			attempts: state.journal.attempts,
			success: cost.confirmed && choice.kind === "model",
		},
	};
}
