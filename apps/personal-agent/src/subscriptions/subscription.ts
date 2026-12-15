// Only a confirmed, revision-checked operation changes a subscription visible to the scheduler.
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { defineDoc, defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import { arr, compile, int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-schema";
import { requireAccess, taskContext } from "../analysis/execution.ts";
import { toolError } from "../analysis/impact.ts";
import type { ToolPolicy } from "../analysis/task.ts";
import { AnalysisError, digest, packageNameSchema, upstreams } from "../tools/protocol.ts";
import { readDependency } from "../tools/read-dependency.ts";

export const ruleSchema = obj({
	minimumImpact: oneOf(["high", "medium", "low"]),
	changeTypes: arr(oneOf(["breaking", "removal"]), { minItems: 1, maxItems: 2, uniqueItems: true }),
});
export type Rule = Static<typeof ruleSchema>;
export type Trigger = { subscriptionId: string; releaseId: number; ruleVersion: number; rule: Rule };

type Scope = {
	ownerId: string;
	projectId: string;
	packageName: string;
	projectSnapshotRef: string;
	source: "offline" | "github";
	repository: string;
};
type Config = Scope & {
	installedVersion: string;
	intervalMs: number;
	ruleVersion: number;
	rule: Rule;
	status: "active" | "paused" | "cancelled";
};
export type Subscription = Config & {
	subscriptionId: string;
	revision: number;
	createdAt: number;
	updatedAt: number;
	confirmedAt: number;
	confirmationSource: "explicit_user";
	ruleOperationId: string;
	startAt: number;
	pausedAt?: number;
	lastResume?: { mode: "catchUp" | "skip"; at: number; operationId: string };
	skipped: { from: number; to: number }[];
	schedule: {
		nextCheckAt: number;
		lastCheckAt?: number;
		cursor?: { publishedAt: number; releaseId: number };
		attempts: number;
		failures: number;
		lastError?: string;
	};
};

const subscriptionId = str({ minLength: 1, maxLength: 128 });
const intervalMs = int({ minimum: 1, maximum: 365 * 24 * 60 * 60 * 1000 });
const subject = {
	projectId: str({ pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 128 }),
	packageName: packageNameSchema,
};
const cancellationTarget = compile(obj(subject));
const changeSchema = union([
	obj({
		kind: lit("create"),
		...subject,
		projectSnapshotRef: digest,
		source: oneOf(["offline", "github"]),
		intervalMs,
		rule: opt(ruleSchema),
	}),
	obj({ kind: lit("update"), subscriptionId, rule: ruleSchema, intervalMs: opt(intervalMs) }),
	obj({ kind: lit("pause"), subscriptionId }),
	obj({ kind: lit("resume"), subscriptionId, mode: oneOf(["catchUp", "skip"]) }),
	obj({ kind: lit("cancel"), subscriptionId }),
]);
type Change = Static<typeof changeSchema>;
const request = compile(changeSchema);

type Proposal = {
	operationId: string;
	kind: Change["kind"];
	mode?: "catchUp" | "skip";
	baseId: string | null;
	baseRevision: number;
	before: Config | null;
	after: Config;
};

export const Subscriptions = defineDoc<{ items: Subscription[] }>({
	kind: "personal.subscriptions",
	scope: "session",
	version: 1,
	initial: () => ({ items: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

const Operations = defineDocFamily<
	{
		proposal?: Proposal;
		decision?: { kind: "confirmed"; receipt: Subscription } | { kind: "rejected" };
	},
	null
>({
	kind: "personal.subscription-operation",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({}),
	checkpointWhen: () => false,
});

// ownerId and projectSnapshotRef are supplied by the authenticated host, never by a model or Release text.
export function subscriptions(harness: Harness, directory: string, policy: ToolPolicy, now: () => number) {
	async function propose(ownerId: string, raw: Change) {
		// This is the structured command boundary. Detach before queuing so later edits cannot change the proposal.
		const change = copyJson(raw);
		if (!/^[A-Za-z0-9_-]{1,128}$/.test(ownerId) || !request.check(change))
			throw new AnalysisError("invalid_input", "invalid_subscription");
		const registration = change.kind === "create" ? register(ownerId, change, directory, policy) : undefined;
		return harness.commit(async (tx) => {
			const { items } = await tx.doc(Subscriptions);
			const current =
				change.kind === "create"
					? items.findLast(
							(s) =>
								s.ownerId === ownerId &&
								s.projectId === change.projectId &&
								s.packageName === change.packageName,
						)
					: items.find((s) => s.ownerId === ownerId && s.subscriptionId === change.subscriptionId);
			const target = registration ?? current;
			if (!target) throw new AnalysisError("scope_denied", "subscription_denied");
			const operationId = randomUUID();
			const operation = await tx.doc(Operations, operationId, null);
			requireSubscriptionAccess(target, directory, policy);
			const before = current && current.status !== "cancelled" ? configuration(current) : null;
			const after = registration ?? transition(before, change);
			if (registration && before && !equivalent(before, registration))
				throw new AnalysisError("request_conflict", "subscription_exists");
			const proposal = {
				operationId,
				kind: change.kind,
				...(change.kind === "resume" && { mode: change.mode }),
				before,
				after: registration && before ? before : after,
			};
			// A new grant does not authorize disclosure of a previous subscription's identity.
			operation.proposal = {
				...proposal,
				baseId: current?.subscriptionId ?? null,
				baseRevision: current?.revision ?? 0,
			};
			return proposal;
		}, context);
	}

	// The authenticated owner can stop a delegation even when its snapshot and subscription ID are hidden.
	async function proposeCancellation(ownerId: string, raw: Pick<Scope, "projectId" | "packageName">) {
		const target = copyJson(raw);
		if (!cancellationTarget.check(target)) throw new AnalysisError("invalid_input", "invalid_subscription");
		const { projectId, packageName } = target;
		const operationId = randomUUID();
		return harness.commit(async (tx) => {
			const { items } = await tx.doc(Subscriptions);
			const current = items.find(
				(s) =>
					s.ownerId === ownerId &&
					s.projectId === projectId &&
					s.packageName === packageName &&
					s.status !== "cancelled",
			);
			if (!current) throw new AnalysisError("scope_denied", "subscription_denied");
			const before = configuration(current);
			(await tx.doc(Operations, operationId, null)).proposal = {
				operationId,
				kind: "cancel",
				baseId: current.subscriptionId,
				baseRevision: current.revision,
				before,
				after: transition(before, { kind: "cancel", subscriptionId: current.subscriptionId }),
			};
			return { operationId, kind: "cancel" as const, projectId, packageName };
		}, context);
	}

	async function readOperation(tx: Tx, ownerId: string, operationId: string) {
		const operation = await tx.doc(Operations, operationId, null);
		if (!operation.proposal || operation.proposal.after.ownerId !== ownerId)
			throw new AnalysisError("scope_denied", "subscription_denied");
		return { operation, proposal: operation.proposal };
	}

	async function confirm(ownerId: string, operationId: string) {
		return commitConfirmation(ownerId, operationId, "full");
	}

	async function confirmCancellation(ownerId: string, operationId: string) {
		const receipt = await commitConfirmation(ownerId, operationId, "cancel");
		return { subscriptionId: receipt.subscriptionId, status: receipt.status };
	}

	async function commitConfirmation(ownerId: string, operationId: string, access: "full" | "cancel") {
		return harness.commit(async (tx) => {
			const { items } = await tx.doc(Subscriptions);
			const { operation, proposal } = await readOperation(tx, ownerId, operationId);
			if (access === "full") requireSubscriptionAccess(proposal.after, directory, policy);
			else if (proposal.kind !== "cancel") throw new AnalysisError("scope_denied", "subscription_denied");
			if (operation.decision?.kind === "rejected") throw new AnalysisError("request_conflict", "already_rejected");
			if (operation.decision) return copyJson(operation.decision.receipt) as Subscription;
			const { after } = proposal;
			const generations = items.filter(
				(s) => s.ownerId === ownerId && s.projectId === after.projectId && s.packageName === after.packageName,
			);
			const current = generations.at(-1);
			// Concurrent, identical creates can share their first receipt. Compare their common predecessor
			// so a proposal from before cancellation cannot approve a later subscription with the same settings.
			const concurrent =
				proposal.kind === "create" && !proposal.before && current?.revision === 1 && equivalent(current, after);
			const base = concurrent ? generations.at(-2) : current;
			if ((base?.subscriptionId ?? null) !== proposal.baseId || (base?.revision ?? 0) !== proposal.baseRevision)
				throw new AnalysisError("request_conflict", "reconfirm_subscription");
			let receipt: Subscription;
			if (proposal.kind === "create" && current && equivalent(current, after)) {
				receipt = copyJson(current) as Subscription;
			} else {
				const at = now();
				if (proposal.kind === "create") {
					receipt = {
						...(copyJson(after) as Config),
						subscriptionId: randomUUID(),
						revision: 1,
						createdAt: at,
						updatedAt: at,
						confirmedAt: at,
						confirmationSource: "explicit_user",
						ruleOperationId: operationId,
						startAt: at,
						skipped: [],
						schedule: { nextCheckAt: at, attempts: 0, failures: 0 },
					};
					items.push(receipt);
				} else {
					if (!current) throw new AnalysisError("request_conflict", "reconfirm_subscription");
					apply(current, proposal, at);
					receipt = copyJson(current) as Subscription;
				}
			}
			operation.decision = { kind: "confirmed", receipt };
			return receipt;
		}, context);
	}

	async function reject(ownerId: string, operationId: string) {
		await harness.commit(async (tx) => {
			const { operation, proposal } = await readOperation(tx, ownerId, operationId);
			if (proposal.kind !== "cancel") requireSubscriptionAccess(proposal.after, directory, policy);
			if (operation.decision?.kind === "confirmed") throw new AnalysisError("request_conflict", "already_confirmed");
			if (!operation.decision) operation.decision = { kind: "rejected" };
		}, context);
	}

	async function list(ownerId: string) {
		const saved = await harness.snapshot(Subscriptions, context);
		return (saved?.items ?? []).filter((sub) => {
			if (sub.ownerId !== ownerId) return false;
			try {
				requireSubscriptionAccess(sub, directory, policy);
				return true;
			} catch (error) {
				if (error instanceof AnalysisError && error.code === "scope_denied") return false;
				throw error;
			}
		});
	}
	async function get(ownerId: string, id: string) {
		return (await list(ownerId)).find((s) => s.subscriptionId === id);
	}
	return { propose, proposeCancellation, confirm, confirmCancellation, reject, list, get };
}

export function requireSubscriptionAccess(sub: Scope, directory: string, policy: ToolPolicy) {
	const { ownerId, projectId, packageName, source, projectSnapshotRef } = sub;
	if (
		sub.repository.startsWith("synthetic/") !== (source === "offline") ||
		!upstreams.some((u) => u.packageName === packageName && u.repository === sub.repository)
	)
		throw new AnalysisError("scope_denied", "upstream_denied");
	// The policy sees no specific target until a Release is selected. Check the actual target again at admission.
	const tools = taskContext(
		directory,
		{ ownerId, projectId, packageName, source, projectSnapshotRef, targetVersion: "" },
		policy,
	);
	requireAccess(tools);
	return tools;
}

function register(
	ownerId: string,
	change: Extract<Change, { kind: "create" }>,
	directory: string,
	policy: ToolPolicy,
): Config {
	const { projectId, packageName, source, projectSnapshotRef, intervalMs } = change;
	const upstream = upstreams.find((u) => u.packageName === packageName);
	if (!upstream) throw new AnalysisError("scope_denied", "upstream_denied");
	const scope = { ownerId, projectId, packageName, source, projectSnapshotRef, repository: upstream.repository };
	const tools = requireSubscriptionAccess(scope, directory, policy);
	const dependency = readDependency({ packageName }, tools);
	if (dependency.kind !== "ok") throw toolError(dependency);
	if (upstream.repository.startsWith("synthetic/") !== (dependency.sourceType === "synthetic"))
		throw new AnalysisError("scope_denied", "upstream_denied");
	return {
		...scope,
		installedVersion: dependency.installedVersion,
		intervalMs,
		status: "active",
		ruleVersion: 1,
		rule: change.rule ?? { minimumImpact: "high", changeTypes: ["breaking", "removal"] },
	};
}

function configuration(sub: Subscription): Config {
	const {
		ownerId,
		projectId,
		packageName,
		projectSnapshotRef,
		source,
		repository,
		installedVersion,
		intervalMs,
		ruleVersion,
		rule,
		status,
	} = sub;
	return {
		ownerId,
		projectId,
		packageName,
		projectSnapshotRef,
		source,
		repository,
		installedVersion,
		intervalMs,
		ruleVersion,
		rule: copyJson(rule) as Rule,
		status,
	};
}

function sameRule(a: Rule, b: Rule) {
	return (
		a.minimumImpact === b.minimumImpact &&
		a.changeTypes.length === b.changeTypes.length &&
		a.changeTypes.every((type) => b.changeTypes.includes(type))
	);
}

function equivalent(previous: Config, next: Config) {
	return (
		previous.status === "active" &&
		previous.projectSnapshotRef === next.projectSnapshotRef &&
		previous.source === next.source &&
		previous.repository === next.repository &&
		previous.intervalMs === next.intervalMs &&
		sameRule(previous.rule, next.rule)
	);
}

function transition(sub: Config | null, change: Change): Config {
	if (sub) {
		switch (change.kind) {
			case "pause":
				if (sub.status === "active") return { ...sub, status: "paused" };
				break;
			case "resume":
				if (sub.status === "paused") return { ...sub, status: "active" };
				break;
			case "cancel":
				return { ...sub, status: "cancelled" };
			case "update":
				return {
					...sub,
					rule: change.rule,
					ruleVersion: sub.ruleVersion + Number(!sameRule(sub.rule, change.rule)),
					intervalMs: change.intervalMs ?? sub.intervalMs,
				};
		}
	}
	throw new AnalysisError("request_conflict", "invalid_subscription_transition");
}

function apply(sub: Subscription, proposal: Proposal, at: number) {
	const { after, operationId, mode } = proposal;
	if (proposal.kind === "pause") sub.pausedAt = at;
	if (mode) {
		if (sub.pausedAt === undefined || sub.pausedAt > at)
			throw new AnalysisError("request_conflict", "invalid_pause_window");
		if (mode === "skip") sub.skipped.push({ from: sub.pausedAt, to: at });
		sub.lastResume = { mode, at, operationId };
		delete sub.pausedAt;
		// Reset retry backoff. Only a new check can replace the result paired with lastCheckAt.
		sub.schedule.failures = 0;
	}
	if (mode || sub.intervalMs !== after.intervalMs) sub.schedule.nextCheckAt = at;
	if (after.ruleVersion !== sub.ruleVersion) {
		sub.rule = copyJson(after.rule) as Rule;
		sub.ruleVersion = after.ruleVersion;
		sub.ruleOperationId = operationId;
		sub.confirmedAt = at;
	}
	sub.status = after.status;
	sub.intervalMs = after.intervalMs;
	sub.revision++;
	sub.updatedAt = at;
}
