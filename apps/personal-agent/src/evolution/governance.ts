// Scoped offline decisions and rollback drills. No analysis task reads these pointers.
import { randomUUID, verify } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import { compile, int, lit, obj, oneOf, str, union } from "@earendil-works/pi-schema";
import type { ToolPolicy } from "../analysis/task.ts";
import { AnalysisError, digest, type ProjectScope } from "../tools/protocol.ts";
import type { PolicyReview } from "./contracts.ts";
import { advance, matches, reconcile, recordRevocation, reserve } from "./holdouts.ts";
import { enable, p0 } from "./policy.ts";
import { batchSize, Evolution, exclusion, type Scope, type Signal, scopeKey } from "./registry.ts";
import { shadowPair } from "./replay.ts";
import { reopenSignal } from "./signals.ts";
import {
	adjudicate,
	approvalMessage,
	type Evidence,
	hash,
	materials,
	planPin,
	type ValidationAuthority,
} from "./validation.ts";

type View = PolicyReview["versions"][number];
type Version = Omit<View, "comparison" | "approvalRequest" | "pendingReconciliation"> & {
	revokedFrom?: { previous: string; sources: string[] };
	action: NonNullable<View["action"]>;
	approval: { revision: number; signature: string } | null;
	nonce: string;
	createdAt: number;
	signalIds: string[];
	holdout: string | null;
	plan: string | null;
	evidence: Evidence | null;
	shadow: { signalId: string; comparison: NonNullable<View["comparison"]>; pin: string } | null;
};
type Book = { revision: number; versions: Version[]; events: PolicyReview["events"] };

export const Policies = defineDocFamily<Book, null>({
	kind: "personal.policy-review",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ revision: 0, versions: [], events: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

// Reserve at lock time, including failed or abandoned evaluations. Never expose this index to M.
const Reserved = defineDoc<{ holdouts: string[]; cases: string[]; lineages: string[] }>({
	kind: "personal.policy-holdouts",
	scope: "session",
	version: 1,
	initial: () => ({ holdouts: [], cases: [], lineages: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

const revision = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const candidate = {
	revision,
	taskId: int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
	action: oneOf(["commonJsCalls", "releaseOrder"]),
};
const target = { revision, version: digest };
const signature = str({ pattern: "^[A-Za-z0-9+/]{86}==$" });
const commands = compile(
	union([
		obj({ kind: lit("rehearse"), ...candidate }),
		obj({ kind: lit("lock"), ...candidate, holdout: digest }),
		obj({
			kind: lit("validate"),
			...target,
			body: str({ minLength: 1, maxLength: 4000000 }),
			owner: signature,
			reviewer: signature,
		}),
		obj({ kind: lit("shadow"), ...target, signalId: str({ pattern: "^[a-f0-9-]{36}$" }) }),
		obj({ kind: lit("approve"), ...target, signature }),
		obj({ kind: oneOf(["confirmDrill", "reject"]), ...target }),
		obj({
			kind: lit("rollback"),
			...target,
			reason: oneOf(["manual", "permission_denied", "wrong_confirmation", "seal_drift"]),
		}),
	]),
);

type Provenance = (id: string) => string | undefined;

export function sourcePin(signal: Signal, releases: readonly string[]) {
	return hash(
		JSON.stringify([
			signal.id,
			signal.reportId,
			signal.snapshot,
			signal.releaseId,
			releases,
			signal.generation,
			signal.skillVersion,
			signal.extractorVersion,
			signal.ruleVersion,
			signal.feedbackType,
			signal.gap,
			signal.createdAt,
			signal.expiresAt,
		]),
	);
}

function versionPin(key: string, row: Version, valid: Provenance) {
	const policy = enable(p0, row.action);
	return hash(
		JSON.stringify([
			"personal-rsi/static-v1",
			key,
			row.nonce,
			row.createdAt,
			row.taskId,
			row.signalIds.map(valid),
			row.parentRevision,
			"M0",
			"P0",
			policy,
			row.mode,
			row.holdout,
			row.plan,
		]),
	);
}

function operation(directory: string, key: string, row: Version, valid: Provenance) {
	return versionPin(key, { ...row, createdAt: 0, nonce: hash(directory) }, valid);
}

function head(row: Version) {
	return row.status === "locked"
		? "locked"
		: hash(
				JSON.stringify([
					row.status,
					row.evidence && hash(row.evidence.body),
					row.shadow?.pin,
					row.approval?.signature,
				]),
			);
}

function shadowPin(version: string, input: string, pair: NonNullable<View["comparison"]>) {
	return hash(
		JSON.stringify([
			version,
			input,
			pair.baselineCalls,
			pair.candidateCalls,
			pair.top3Changed,
			pair.modelRequests,
			pair.externalRuns,
			pair.microCny,
		]),
	);
}

function transition(book: Book, row: Version, status: Version["status"], reason: string, at: number) {
	row.status = status;
	book.events.push({ revision: ++book.revision, version: row.version, at, reason });
}

function inactive(row: Version) {
	return row.status === "rolled_back" || row.status === "rejected" || row.status === "isolated";
}

function approval(row: Version, revision: number) {
	if (!row.evidence || !row.shadow) fail("approval_blocked");
	return approvalMessage(row.version, revision, hash(row.evidence.body), row.shadow.pin);
}

function fail(reason: string): never {
	throw new AnalysisError("request_conflict", reason);
}

export function governance(
	harness: Harness,
	directory: string,
	policy: ToolPolicy,
	now: () => number,
	allowed: (scope: ProjectScope) => boolean,
	authority?: ValidationAuthority,
) {
	async function revokeVersions(tx: Tx, key: string, signalId: string | undefined, at: number) {
		const book = await tx.doc(Policies, key, null);
		for (const row of book.versions) {
			if (!inactive(row) && (!signalId || row.signalIds.includes(signalId) || row.shadow?.signalId === signalId)) {
				const previous = head(row);
				transition(book, row, "isolated", signalId ? "revoked" : "disabled", at);
				if (row.mode === "independent") {
					const ids = signalId ? [signalId] : [...row.signalIds, ...(row.shadow ? [row.shadow.signalId] : [])];
					const sources = ids.map((id) => hash(id));
					row.revokedFrom = { previous, sources };
					try {
						if (!authority) fail("ledger_unavailable");
						recordRevocation(authority.ledger, directory, row.nonce, previous, head(row), sources);
						reconcile(authority.ledger, directory, [row.nonce]);
					} catch {
						// Never block local revocation when the custodian cannot be reached.
						book.events.push({
							revision: ++book.revision,
							version: row.version,
							at,
							reason: "ledger_unavailable",
						});
					}
				}
			}
		}
	}

	function inspect(scope: Scope, row: Version, valid: Provenance, at: number) {
		if (
			!inactive(row) &&
			row.mode === "independent" &&
			authority &&
			!matches(authority.ledger, directory, row.nonce, row.createdAt, head(row))
		)
			return "binding_drift";
		if (!row.signalIds.every(valid)) return "source_unavailable";
		if (versionPin(scopeKey(scope), row, valid) !== row.version) return "seal_drift";
		if (row.shadow) {
			const { signalId, comparison, pin } = row.shadow;
			const source = valid(signalId);
			if (!source) return "source_unavailable";
			if (shadowPin(row.version, source, comparison) !== pin) return "seal_drift";
		}
		if (inactive(row)) return;
		if (row.mode === "independent") {
			const { holdout, plan, version, createdAt, evidence } = row;
			const trusted = holdout && authority?.lookup(scope, holdout);
			if (
				!holdout ||
				!trusted ||
				!authority ||
				!plan ||
				trusted.ledgerId !== authority.ledger.id ||
				planPin(trusted, scope, at) !== plan
			)
				return "plan_unavailable";
			if (row.nonce !== operation(directory, scopeKey(scope), row, valid)) return "foreign_session";
			if (
				row.status !== "locked" &&
				(!evidence || adjudicate(trusted, { holdout, plan, version, createdAt }, evidence, at) !== "validated")
			)
				return "seal_drift";
			if (
				row.status === "approved" &&
				(!row.approval ||
					!row.shadow ||
					!verify(
						null,
						approval(row, row.approval.revision),
						trusted.owner,
						Buffer.from(row.approval.signature, "base64"),
					))
			)
				return "seal_drift";
		} else if (row.status === "approved" || row.status === "validated") return "seal_drift";
		if ((row.status === "approved" || row.status === "observed" || row.status === "confirmed_drill") && !row.shadow)
			return "seal_drift";
	}

	function view(scope: Scope, book: Book | undefined, valid: Provenance): PolicyReview {
		const versions = (book?.versions ?? []).map<View>((row) => {
			const { version, mode, action, taskId, parentRevision } = row;
			let status = row.status;
			let pendingReconciliation = false;
			try {
				if (
					row.revokedFrom &&
					(!authority || !matches(authority.ledger, directory, row.nonce, row.createdAt, head(row)))
				)
					pendingReconciliation = true;
				if (inspect(scope, row, valid, now())) status = "isolated";
			} catch {
				// A read-only projection must never grant access on unknown custodian state.
				status = "isolated";
				pendingReconciliation = mode === "independent";
			}
			return {
				version,
				mode,
				...(pendingReconciliation && { pendingReconciliation: true as const }),
				...(status !== "isolated" && { action }),
				...(book &&
					mode === "independent" &&
					status === "observed" && { approvalRequest: approval(row, book.revision).toString("utf8") }),
				taskId,
				parentRevision,
				status,
				...(row.shadow && status !== "isolated" && { comparison: { ...row.shadow.comparison } }),
			};
		});
		const verified = versions.filter(
			(row) =>
				row.mode === "independent" &&
				(row.status === "validated" || row.status === "observed" || row.status === "approved"),
		);
		return {
			revision: book?.revision ?? 0,
			live: "P0",
			offline: verified.at(-1)?.version ?? "P0",
			shadow: versions.findLast((row) => row.status === "observed")?.version ?? null,
			approved: verified.findLast((row) => row.status === "approved")?.version ?? null,
			rehearsal: versions.findLast((row) => row.status === "confirmed_drill")?.version ?? "P0",
			versions,
			events: book?.events.map((event) => ({ ...event })) ?? [],
		};
	}

	async function govern(project: ProjectScope, raw: unknown) {
		const scope = { ...project };
		if (!commands.check(raw)) throw new AnalysisError("invalid_input", "invalid_policy_command");
		const command = { ...raw };
		if (!allowed(scope)) return;
		const key = scopeKey(scope);
		const snapshot = await harness.snapshot(Evolution, key, context);
		if (!snapshot?.enabled) fail("learning_disabled");
		const sources = new Map<string, Extract<Awaited<ReturnType<typeof reopenSignal>>, { kind: "available" }>>();
		for (const item of snapshot.signals) {
			if (exclusion(snapshot, item, now())) continue;
			const source = await reopenSignal(harness, directory, policy, scope, item, authority?.ledger);
			if (source.kind === "available") sources.set(item.id, source);
		}
		let pending: string | undefined;
		const result = await harness.commit(async (tx) => {
			const state = await tx.doc(Evolution, key, null);
			const book = await tx.doc(Policies, key, null);
			const reserved = command.kind === "lock" ? await tx.doc(Reserved) : undefined;
			if (!allowed(scope)) throw new AnalysisError("scope_denied", "policy_denied");
			if (!state.enabled || state.revision !== snapshot.revision || command.revision !== book.revision)
				fail("stale_policy");
			const checked = new Map<string, string>();
			function available(id: string) {
				const item = state.signals.find((s) => s.id === id);
				const source = sources.get(id);
				if (!item || exclusion(state, item, now()) || !source?.allowed()) return;
				if (!checked.has(id) && source.verify())
					checked.set(id, sourcePin(item, source.original.report.releaseSnapshotRefs));
				return checked.get(id);
			}
			const at = now();
			for (const row of book.versions) {
				if (inactive(row)) continue;
				const reason = inspect(scope, row, available, at);
				if (reason) transition(book, row, "isolated", reason, at);
			}
			// Commit isolation even when it invalidated the requested transition.
			if (book.revision !== command.revision) return view(scope, book, available);
			if (command.kind === "lock" || command.kind === "rehearse") {
				const batch = state.batches.find((b) => b.taskId === command.taskId);
				if (
					!batch ||
					batch.state.kind !== "settled" ||
					batch.state.decision.kind !== "blocked" ||
					!batch.state.decision.trials.some((t) => t.action === command.action) ||
					batch.signalIds.length !== batchSize ||
					!batch.signalIds.every(available)
				)
					fail("unavailable_trial");
				const mode = command.kind === "lock" ? "independent" : "drill";
				if (book.versions.some((v) => !inactive(v) && v.status !== "approved" && v.status !== "confirmed_drill"))
					fail("review_pending");
				if (book.versions.some((v) => v.taskId === batch.taskId && v.action === command.action && v.mode === mode))
					fail("duplicate_trial");
				const row: Version = {
					version: "",
					nonce: randomUUID(),
					approval: null,
					createdAt: at,
					taskId: command.taskId,
					action: command.action,
					signalIds: [...batch.signalIds],
					mode,
					parentRevision: book.revision,
					status: "locked",
					plan: null,
					holdout: null,
					evidence: null,
					shadow: null,
				};
				if (command.kind === "lock") {
					const plan = authority?.lookup(scope, command.holdout);
					if (!reserved || !plan || !authority) fail("independent_plan_required");
					if (
						reserved.holdouts.includes(command.holdout) ||
						plan.cases.some((c) => reserved.cases.includes(c.id) || reserved.lineages.includes(c.lineage))
					)
						fail("spent_holdout");
					const pin = planPin(plan, scope, at);
					if (
						!pin ||
						plan.action !== row.action ||
						plan.holdout !== command.holdout ||
						plan.ledgerId !== authority.ledger.id
					)
						fail("independent_plan_required");
					reserved.holdouts.push(command.holdout);
					reserved.cases.push(...plan.cases.map((c) => c.id));
					reserved.lineages.push(...new Set(plan.cases.map((c) => c.lineage)));
					row.holdout = command.holdout;
					row.plan = pin;
					row.nonce = operation(directory, key, row, available);
					row.createdAt = reserve(authority.ledger, directory, row.nonce, materials(plan), at);
					pending = row.nonce;
				}
				row.version = versionPin(key, row, available);
				book.versions.push(row);
				transition(book, row, "locked", mode === "drill" ? "drill_only" : "holdout_reserved", at);
			} else {
				const row = book.versions.find((v) => v.version === command.version);
				if (!row || inactive(row)) fail("inactive_version");
				const previous = head(row);
				switch (command.kind) {
					case "validate": {
						const { holdout, plan, version, createdAt } = row;
						const trusted = holdout && authority?.lookup(scope, holdout);
						if (row.status !== "locked" || !plan || !holdout || !trusted || planPin(trusted, scope, at) !== plan)
							fail("not_locked");
						const evidence = { body: command.body, owner: command.owner, reviewer: command.reviewer };
						const result = adjudicate(trusted, { holdout, plan, version, createdAt }, evidence, at);
						if (result === "validated") row.evidence = evidence;
						transition(book, row, result === "validated" ? "validated" : "rejected", result, at);
						break;
					}
					case "shadow": {
						if (row.status !== (row.mode === "drill" ? "locked" : "validated")) fail("not_ready_for_shadow");
						const source = sources.get(command.signalId);
						const input = available(command.signalId);
						if (!source || row.signalIds.includes(command.signalId) || !input) fail("fresh_signal_required");
						const comparison = shadowPair(directory, source.original, row.action);
						checked.clear();
						if (!allowed(scope) || !available(command.signalId) || inspect(scope, row, available, now()))
							fail("shadow_invalidated");
						row.shadow = {
							signalId: command.signalId,
							comparison,
							pin: shadowPin(row.version, input, comparison),
						};
						transition(book, row, "observed", "shadow", now());
						break;
					}
					case "approve":
					case "confirmDrill":
						if (row.status !== "observed" || (command.kind === "approve") !== (row.mode === "independent"))
							fail("approval_blocked");
						if (command.kind === "approve") {
							const trusted = row.holdout && authority?.lookup(scope, row.holdout);
							if (
								!trusted ||
								planPin(trusted, scope, at) !== row.plan ||
								!verify(
									null,
									approval(row, book.revision),
									trusted.owner,
									Buffer.from(command.signature, "base64"),
								)
							)
								fail("owner_signature_required");
							row.approval = { revision: book.revision, signature: command.signature };
						}
						transition(book, row, command.kind === "approve" ? "approved" : "confirmed_drill", command.kind, at);
						break;
					case "reject":
						if (row.status === "approved" || row.status === "confirmed_drill") fail("rollback_required");
						transition(book, row, "rejected", "owner_rejected", at);
						break;
					case "rollback":
						transition(book, row, "rolled_back", command.reason, at);
				}
				if (row.mode === "independent" && authority)
					advance(authority.ledger, directory, row.nonce, previous, head(row));
			}
			return view(scope, book, available);
		}, context);
		// The external reservation survives a local abort. Only acknowledge after Durable commits.
		if (pending && authority) advance(authority.ledger, directory, pending, "locked", "locked");
		return result;
	}

	// Explicit host repair also works while learning is disabled. GET projections never flush writes.
	async function reconcileRevocations(scope: ProjectScope) {
		if (!authority || !allowed(scope)) fail("scope_denied");
		const book = await harness.snapshot(Policies, scopeKey(scope), context);
		if (!allowed(scope)) fail("scope_denied");
		for (const row of book?.versions ?? []) {
			if (row.revokedFrom)
				recordRevocation(
					authority.ledger,
					directory,
					row.nonce,
					row.revokedFrom.previous,
					head(row),
					row.revokedFrom.sources,
				);
		}
		return reconcile(
			authority.ledger,
			directory,
			book?.versions.filter((row) => row.mode === "independent").map((row) => row.nonce) ?? [],
		);
	}

	return { govern, view, revokeVersions, reconcileRevocations };
}
