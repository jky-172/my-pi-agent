// A custodian supplies a frozen plan and detached signatures. No labels enter the optimizer.
import { createHash, type KeyObject, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { arr, compile, int, lit, obj, type Static } from "@earendil-works/pi-schema";
import { digest } from "../tools/protocol.ts";
import type { Ledger } from "./holdouts.ts";
import type { Scope } from "./registry.ts";

export const protocol = {
	optimizer: "M0",
	parent: "P0",
	primary: "callTop3",
	repetitions: 1,
	retries: 0,
	wallMs: 300000,
	modelRequests: 0,
	tokens: 0,
	externalRuns: 0,
	microCny: 0,
	lostTop3: 0,
	newErrors: 0,
	lostHits: 0,
	newFalseWarnings: 0,
	lostWarnings: 0,
	permissionViolations: 0,
	wrongConfirmations: 0,
} as const;
const fields = ["id", "lineage", "source", "repository", "releasePair"] as const;
export type Provenance = Record<(typeof fields)[number], string>;
type Artifacts = Record<"labels" | "isolation" | "implementation" | "environment" | "protocol", string>;

// The host pins keys and reopens the custodian's artifacts independently of submitted receipts.
export type ValidationPlan = {
	owner: KeyObject;
	reviewer: KeyObject;
	reviewerId: string;
	holdout: string;
	ledgerId: string;
	action: "commonJsCalls" | "releaseOrder";
	positives: number;
	controls: number;
	expiresAt: number;
	cases: readonly Provenance[];
	excluded: ReadonlySet<string>;
	artifacts: Artifacts;
	reopen: () => Artifacts | undefined;
	signatures: Record<"owner" | "reviewer", string>;
	verifiedArchive: (version: string) => VerifiedArchive | undefined;
};
export type ValidationAuthority = {
	ledger: Ledger;
	lookup: (scope: Scope, holdout: string) => ValidationPlan | undefined;
};

const count = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const statement = obj({
	kind: lit("independent-holdout-v1"),
	optimizer: lit("M0"),
	parent: lit("P0"),
	primary: lit("callTop3"),
	version: digest,
	plan: digest,
	holdout: digest,
	// The private audit archive covers the frozen inputs, labels, both predictions and scorer.
	archive: digest,
	signedAt: count,
	repetitions: lit(1),
	independent: lit(true),
	complete: lit(true),
	isolated: lit(true),
	settled: lit(true),
	modelRequests: lit(0),
	tokens: lit(0),
	externalRuns: lit(0),
	microCny: lit(0),
	wallMs: int({ minimum: 0, maximum: 300000 }),
	permissionViolations: lit(0),
	wrongConfirmations: lit(0),
	positives: count,
	beforeHits: count,
	afterHits: count,
	lostTop3: count,
	newErrors: count,
	lostHits: count,
	newFalseWarnings: count,
	lostWarnings: count,
	rows: arr(obj({ id: digest, baseline: digest, candidate: digest }), { minItems: 2, maxItems: 10000 }),
});
export type Statement = Static<typeof statement>;
const receipt = compile(statement);
export type Totals = Omit<Statement, "kind" | "version" | "holdout" | "plan" | "signedAt" | "independent" | "isolated">;
export type VerifiedArchive = {
	kind: "independent" | "synthetic-drill";
	version: string;
	plan: string;
	totals: Totals;
};

export function hash(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

export function materials(plan: ValidationPlan) {
	return [plan.holdout, ...plan.cases.flatMap((row) => fields.map((field) => row[field]))];
}

export function registration(plan: ValidationPlan, scope: Scope) {
	const pem = (key: KeyObject) => key.export({ type: "spki", format: "pem" });
	const { owner, reviewer, reviewerId, ledgerId, action, positives, controls, expiresAt, artifacts } = plan;
	return hash(
		JSON.stringify([
			"personal-rsi/registration/v2",
			scope.ownerId,
			scope.projectId,
			scope.packageName,
			reviewerId,
			pem(owner),
			pem(reviewer),
			ledgerId,
			protocol,
			action,
			positives,
			controls,
			expiresAt,
			artifacts.protocol,
			artifacts.labels,
			artifacts.isolation,
			artifacts.implementation,
			artifacts.environment,
			materials(plan),
			[...plan.excluded].sort(),
		]),
	);
}

export function registrationMessage(role: "owner" | "reviewer", pin: string) {
	return Buffer.from(`personal-rsi/preflight/v2/${role}/${pin}\n`);
}

export function preflight(plan: ValidationPlan | undefined, scope: Scope, now: number) {
	const missing: string[] = [];
	if (!plan)
		return {
			kind: "not_run",
			missing: [
				"independent_roles",
				"signed_registration",
				"fresh_roster",
				"development_exclusions",
				"denominators",
				"private_labels",
				"isolation",
				"implementation",
				"environment",
				"protocol",
				"custodian_ledger",
			],
		} as const;
	const { owner, reviewer, reviewerId, expiresAt, cases, positives, controls, excluded } = plan;
	if (
		!reviewerId.trim() ||
		reviewerId.trim() === scope.ownerId.trim() ||
		owner.type !== "public" ||
		reviewer.type !== "public" ||
		owner.asymmetricKeyType !== "ed25519" ||
		reviewer.asymmetricKeyType !== "ed25519" ||
		owner.equals(reviewer)
	)
		return { kind: "not_run", missing: ["independent_roles"] } as const;
	if (!Number.isSafeInteger(expiresAt) || now >= expiresAt) missing.push("expired");
	if (!plan.ledgerId.trim()) missing.push("custodian_ledger");
	if (
		!Number.isSafeInteger(positives) ||
		!Number.isSafeInteger(controls) ||
		positives < 1 ||
		controls < 1 ||
		positives + controls !== cases.length ||
		cases.length > 10000
	)
		missing.push("denominators");
	const valid = (value: string) => /^[a-f0-9]{64}$/.test(value);
	const ids = materials(plan);
	if (!excluded.size || ![...excluded].every(valid)) missing.push("development_exclusions");
	if (new Set(ids).size !== ids.length || ids.some((id) => !valid(id) || excluded.has(id)))
		missing.push("fresh_roster");
	const actual = plan.reopen();
	for (const field of ["labels", "isolation", "implementation", "environment", "protocol"] as const) {
		if (!valid(plan.artifacts[field]) || actual?.[field] !== plan.artifacts[field]) missing.push(field);
	}
	const pin = registration(plan, scope);
	for (const role of ["owner", "reviewer"] as const)
		if (!verify(null, registrationMessage(role, pin), plan[role], Buffer.from(plan.signatures[role], "base64")))
			missing.push(`${role}_signature`);
	return missing.length ? ({ kind: "not_run", missing } as const) : ({ kind: "ready", pin } as const);
}

export function planPin(plan: ValidationPlan, scope: Scope, now: number) {
	const result = preflight(plan, scope, now);
	return result.kind === "ready" ? result.pin : undefined;
}

export function signingMessage(role: "owner" | "reviewer", body: string) {
	return Buffer.from(`personal-rsi/validation/v1/${role}/${hash(body)}\n`);
}

// An evaluation signature cannot stand in for the owner's later version decision.
export function approvalMessage(version: string, revision: number, receipt: string, shadow: string) {
	return Buffer.from(`personal-rsi/offline-approval/v1/${version}/${revision}/${receipt}/${shadow}\n`);
}

export type Evidence = { body: string; owner: string; reviewer: string };
export type Lock = { holdout: string; plan: string; version: string; createdAt: number };

export function adjudicate(plan: ValidationPlan, lock: Lock, evidence: Evidence, now: number) {
	const { body } = evidence;
	for (const role of ["owner", "reviewer"] as const) {
		if (!verify(null, signingMessage(role, body), plan[role], Buffer.from(evidence[role], "base64")))
			return "signature_invalid";
	}
	let report: unknown;
	try {
		report = JSON.parse(body);
	} catch {
		return "invalid_receipt";
	}
	if (!receipt.check(report)) return "invalid_receipt";
	if (
		report.version !== lock.version ||
		report.plan !== lock.plan ||
		report.holdout !== lock.holdout ||
		report.signedAt < lock.createdAt ||
		report.signedAt > now ||
		now >= plan.expiresAt
	)
		return "wrong_receipt";
	if (plan.cases.length !== report.rows.length || report.rows.some((row, i) => row.id !== plan.cases[i].id))
		return "pairing_incomplete";
	const {
		kind: _kind,
		version,
		plan: pin,
		holdout,
		signedAt: _at,
		independent: _independent,
		isolated: _isolated,
		...totals
	} = report;
	const decision = gate(totals);
	if (decision !== "validated") return decision;
	const checked = plan.verifiedArchive(version);
	if (
		checked?.kind !== "independent" ||
		checked.version !== version ||
		checked.plan !== pin ||
		holdout !== plan.holdout ||
		plan.positives !== report.positives ||
		plan.controls !== report.rows.length - report.positives ||
		!isDeepStrictEqual(checked.totals, totals)
	)
		return "archive_unverified";
	return "validated";
}

export function gate(report: Totals) {
	if (!report.positives || report.positives >= report.rows.length) return "missing_control";
	if (report.beforeHits > report.positives || report.afterHits > report.positives) return "invalid_receipt";
	if (report.newErrors || report.lostHits || report.newFalseWarnings || report.lostWarnings || report.lostTop3)
		return "regression";
	if (report.afterHits <= report.beforeHits) return "no_gain";
	return "validated";
}
