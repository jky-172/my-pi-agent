// Scan due subscriptions independently. Durable owns every admitted analysis and its recovery.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDocFamily, type Harness, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { ModelSettings } from "../agent/model.ts";
import { requireAccess, taskContext } from "../analysis/execution.ts";
import type { AdmitAnalysis } from "../analysis/requests.ts";
import { versions } from "../analysis/snapshots.ts";
import type { AnalysisResult, ToolPolicy } from "../analysis/task.ts";
import { githubReleases } from "../connectors/github-releases.ts";
import { requireSubscriptionAccess, type Subscription, Subscriptions } from "../subscriptions/subscription.ts";
import { AnalysisError, checkAccess } from "../tools/protocol.ts";
import { type EventInput, type Position, prepareBatch } from "./release-check.ts";

type Mapping = { releaseId: number; analysisId: string; taskId: TaskId<AnalysisResult> };
export const SubscriptionEvents = defineDocFamily<{ items: Mapping[] }, null>({
	kind: "personal.subscription-events",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ items: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

export type CheckTrace = {
	subscriptionId: string;
	kind: "checked" | "failed" | "stale";
	scheduledAt: number;
	startedAt: number;
	endedAt: number;
	before: Position | null;
	after: Position | null;
	fetched: number;
	pages: number;
	duplicates: number;
	created: Mapping[];
	ruleVersion: number;
	skillVersion: string;
	error?: string;
};

export type Admission = Mapping & {
	subscriptionId: string;
	kind: "event_drafted" | "admission_drafted" | "admission_committed";
};

export type SchedulerOptions = {
	now?: () => number;
	pollMs?: number;
	timeoutMs?: number;
	signal?: AbortSignal;
	offlineRequest?: typeof fetch;
	model?: ModelSettings;
	onCheck?: (trace: CheckTrace) => void;
	onAdmission?: (event: Admission) => void;
};

export function scheduler(
	harness: Harness,
	directory: string,
	policy: ToolPolicy,
	admit: AdmitAnalysis,
	options: SchedulerOptions = {},
	admitLearning?: (signal: AbortSignal) => Promise<TaskId | undefined>,
) {
	const { now = Date.now, pollMs = 30000, timeoutMs = 30000, offlineRequest, onCheck } = options;
	function observe(kind: Admission["kind"], subscriptionId: string, event: Mapping) {
		try {
			// Expose only scalar identities, never a transaction draft or the scheduler's mapping.
			options.onAdmission?.({ kind, subscriptionId, ...event });
		} catch {
			console.error("Subscription admission listener failed");
		}
	}
	const model = options.model && { ...options.model };
	if (model && model.provider !== "faux") throw new AnalysisError("invalid_input", "Proactive models must be offline");
	if (![pollMs, timeoutMs].every((ms) => Number.isSafeInteger(ms) && ms > 0 && ms <= 2147483647))
		throw new AnalysisError("invalid_input", "Invalid scheduler interval");
	const shutdown = new AbortController();
	const signal = options.signal ? AbortSignal.any([options.signal, shutdown.signal]) : shutdown.signal;
	const running = new Set<string>();
	const scans = new Set<Promise<CheckTrace[]>>();
	let timer: NodeJS.Timeout | undefined;

	async function start() {
		await tick();
		if (!signal.aborted && !timer) {
			timer = setInterval(() => {
				void tick().catch(() => console.error("Subscription scan failed"));
			}, pollMs);
		}
	}

	async function stop() {
		clearInterval(timer);
		shutdown.abort();
		await Promise.allSettled(scans);
	}

	function tick() {
		const scan = due().finally(() => scans.delete(scan));
		scans.add(scan);
		return scan;
	}

	async function due() {
		if (signal.aborted) return [];
		const subscriptions = await harness.snapshot(Subscriptions, context);
		const checks: Promise<CheckTrace>[] = [];
		const at = now();
		for (const sub of subscriptions?.items ?? []) {
			if (signal.aborted) break;
			if (sub.status !== "active" || sub.schedule.nextCheckAt > at || running.has(sub.subscriptionId)) continue;
			running.add(sub.subscriptionId);
			checks.push(check(sub).finally(() => running.delete(sub.subscriptionId)));
		}
		// A failed storage call must not let shutdown close the Harness under another running check.
		const results = await Promise.allSettled(checks);
		if (!checks.length && !running.size && !signal.aborted) await admitLearning?.(signal);
		return results.map((result) => {
			if (result.status === "rejected") throw result.reason;
			return result.value;
		});
	}

	async function check(sub: Subscription): Promise<CheckTrace> {
		const trace: CheckTrace = {
			subscriptionId: sub.subscriptionId,
			kind: "stale",
			scheduledAt: sub.schedule.nextCheckAt,
			startedAt: now(),
			endedAt: 0,
			before: sub.schedule.cursor ?? null,
			after: sub.schedule.cursor ?? null,
			fetched: 0,
			pages: 0,
			duplicates: 0,
			created: [],
			ruleVersion: sub.ruleVersion,
			skillVersion: versions.skillVersion,
		};
		try {
			const tools = requireSubscriptionAccess(sub, directory, policy);
			const request = sub.source === "github" ? policy.githubRequest : offlineRequest;
			if (!request || (sub.source === "offline") !== sub.repository.startsWith("synthetic/"))
				throw new AnalysisError("scope_denied", "No approved transport");
			const result = await githubReleases(sub.repository, {
				request,
				signal,
				timeoutMs,
				maxPages: 10,
				authorize: () => !checkAccess(tools, sub.packageName, "fetch_release_range"),
				onPage(received) {
					trace.fetched += received;
				},
			});
			trace.pages = result.pagesFetched;
			trace.duplicates = trace.fetched - result.items.length;
			if (result.reason) trace.error = result.reason;
			else {
				const events = await harness.snapshot(SubscriptionEvents, sub.subscriptionId, context);
				signal.throwIfAborted();
				requireAccess(tools);
				const existing = new Set(events?.items.map((e) => e.releaseId));
				const batch = prepareBatch(sub, result.items, existing, directory, policy, model);
				const root = await harness.root(context);
				const committed = await root.commit((tx) => commitBatch(tx, sub, batch), context);
				if (committed) {
					for (const event of committed.created) observe("admission_committed", sub.subscriptionId, event);
					trace.kind = "checked";
					trace.after = committed.after;
					trace.created = committed.created;
					trace.duplicates += batch.length - trace.created.length;
				}
			}
		} catch (error) {
			trace.error =
				error instanceof AnalysisError
					? error.message === "release_limit"
						? "release_limit"
						: error.code
					: signal.aborted
						? "cancelled"
						: "check_failed";
		}
		if (trace.error && !signal.aborted) {
			const reason = trace.error;
			const saved = await harness.commit(async (tx) => {
				const current = await unchanged(tx, sub);
				if (!current || signal.aborted) return false;
				const state = current.schedule;
				state.lastError = reason;
				state.attempts++;
				state.failures++;
				const delay = Math.min(3600000, 1000 * 2 ** Math.min(12, state.failures - 1));
				state.lastCheckAt = now();
				state.nextCheckAt = state.lastCheckAt + Math.max(delay, current.intervalMs);
				return true;
			}, context);
			if (saved) trace.kind = "failed";
		}
		trace.endedAt = now();
		try {
			onCheck?.(trace);
		} catch {
			console.error("Subscription trace listener failed");
		}
		return trace;
	}

	async function commitBatch(tx: Tx, sub: Subscription, batch: EventInput[]) {
		const current = await unchanged(tx, sub);
		if (!current || signal.aborted) return;
		const { subscriptionId, ruleVersion, rule } = current;
		const events = await tx.doc(SubscriptionEvents, subscriptionId, null);
		requireSubscriptionAccess(current, directory, policy);
		const existing = new Set(events.items.map((item) => item.releaseId));
		const created: Mapping[] = [];
		// The batch is ordered by publication time and ID. Edits to a known ID cannot move its admission point.
		let last: EventInput | undefined;
		for (const candidate of batch) {
			const { releaseId, input } = candidate;
			if (existing.has(releaseId)) continue;
			if (!input) throw new AnalysisError("request_conflict", "Missing event mapping");
			const taskId = await admit(tx, input, { subscriptionId, releaseId, ruleVersion, rule });
			const event = { releaseId, analysisId: input.analysisId, taskId };
			events.items.push(event);
			created.push(event);
			observe("event_drafted", subscriptionId, event);
			last = candidate;
		}
		const state = current.schedule;
		state.attempts++;
		state.failures = 0;
		delete state.lastError;
		state.lastCheckAt = now();
		state.nextCheckAt = state.lastCheckAt + current.intervalMs;
		const before = sub.schedule.cursor;
		let after = before ?? null;
		if (
			last &&
			(!before ||
				last.publishedAt > before.publishedAt ||
				(last.publishedAt === before.publishedAt && last.releaseId > before.releaseId))
		) {
			after = { publishedAt: last.publishedAt, releaseId: last.releaseId };
			state.cursor = after;
		}
		for (const event of created) observe("admission_drafted", subscriptionId, event);
		// Recheck after all observers. A revocation discards the entire batch, including the cursor.
		signal.throwIfAborted();
		requireSubscriptionAccess(current, directory, policy);
		for (const { input } of batch) if (input) requireAccess(taskContext(directory, input, policy));
		return { created, after };
	}

	return { start, stop, tick };
}

// Revisions detect a pause/resume pair. Attempts detect another successful or failed scan with the same cursor.
async function unchanged(tx: Tx, sub: Subscription) {
	const current = (await tx.doc(Subscriptions)).items.find((s) => s.subscriptionId === sub.subscriptionId);
	if (!current || current.status !== "active" || current.revision !== sub.revision) return;
	const { schedule } = current;
	if (
		schedule.attempts !== sub.schedule.attempts ||
		schedule.nextCheckAt !== sub.schedule.nextCheckAt ||
		schedule.cursor?.publishedAt !== sub.schedule.cursor?.publishedAt ||
		schedule.cursor?.releaseId !== sub.schedule.cursor?.releaseId
	)
		return;
	return current;
}
