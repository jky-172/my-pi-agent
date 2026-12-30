// Read-only qualification of a host registration. Never lock a version or invoke the private scorer.
import { checkLedger } from "./holdouts.ts";
import type { Scope } from "./registry.ts";
import { materials, preflight, type ValidationAuthority, type ValidationPlan } from "./validation.ts";

type Status =
	| "missing"
	| "invalid_signature"
	| "mismatch"
	| "unverifiable"
	| "verified"
	| "expired"
	| "spent"
	| "pending";
type Request = { scope: Scope; holdout: string; action: ValidationPlan["action"] };
export type Checklist = { kind: "ready" | "not_run"; checks: Record<string, Status> };

export function checklist(
	authority: ValidationAuthority | undefined,
	request: Request,
	directory: string,
	now: number,
): Checklist {
	const { scope, holdout, action } = request;
	const checks: Record<string, Status> = {};
	const absent = preflight(undefined, scope, now);
	if (absent.kind === "not_run") for (const key of absent.missing) checks[key] = "missing";
	let plan: ValidationPlan | undefined;
	try {
		plan = authority?.lookup(scope, holdout);
	} catch {
		checks.registration = "unverifiable";
	}
	if (!plan || !authority) return { kind: "not_run", checks };
	checks.registration = plan.holdout === holdout && plan.action === action ? "verified" : "mismatch";
	for (const field of [
		"independent_roles",
		"denominators",
		"fresh_roster",
		"development_exclusions",
		"signed_registration",
		"validity",
	])
		checks[field] = "verified";
	let actual: ReturnType<ValidationPlan["reopen"]>;
	try {
		actual = plan.reopen();
	} catch {
		actual = undefined;
	}
	for (const field of ["protocol", "implementation", "environment", "labels", "isolation"] as const) {
		const expected = plan.artifacts[field];
		checks[field === "labels" ? "private_labels" : field] = !expected
			? "missing"
			: !actual
				? "unverifiable"
				: actual[field] === expected
					? "verified"
					: "mismatch";
	}
	const result = preflight({ ...plan, reopen: () => actual }, scope, now);
	if (result.kind === "not_run") {
		for (const issue of result.missing) {
			if (issue === "owner_signature" || issue === "reviewer_signature") {
				const signature = issue === "owner_signature" ? plan.signatures.owner : plan.signatures.reviewer;
				checks[issue] = signature ? "invalid_signature" : "missing";
				checks.signed_registration = checks[issue];
			} else if (issue === "expired") checks.validity = "expired";
			else if (issue === "independent_roles") {
				checks.independent_roles = plan.reviewerId.trim() ? "mismatch" : "missing";
				for (const key of [
					"denominators",
					"fresh_roster",
					"development_exclusions",
					"signed_registration",
					"validity",
				])
					checks[key] = "unverifiable";
			} else {
				const key = issue === "labels" ? "private_labels" : issue;
				if (checks[key] === "verified") checks[key] = "mismatch";
			}
		}
	}
	try {
		const state = checkLedger(authority.ledger, directory, materials(plan));
		checks.custodian_ledger = !plan.ledgerId
			? "missing"
			: plan.ledgerId !== authority.ledger.id
				? "mismatch"
				: state === "available"
					? "verified"
					: state;
	} catch {
		checks.custodian_ledger = "unverifiable";
	}
	return {
		kind:
			result.kind === "ready" && Object.values(checks).every((status) => status === "verified")
				? "ready"
				: "not_run",
		checks,
	};
}
