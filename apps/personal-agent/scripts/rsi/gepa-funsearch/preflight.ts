// Read-only host qualification. A ready result neither reserves material nor executes a prediction.
import assert from "node:assert/strict";
import { type KeyObject, verify } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { checkLedger, type Ledger } from "../../../src/evolution/holdouts.ts";
import { checkRoster, materials, type Roster } from "./independence.ts";
import { checkRegistration, pinOf, type Registration } from "./registration.ts";

type Role = "owner" | "reviewer";
type Identity = { id: string; key: KeyObject };
type Trust = Record<Role, Identity> & { ledger: Ledger; directory: string };
type Request = { registration: Registration; roster: Roster; expiresAt: number };
export type Submission = Request & { signatures: Record<Role, string> };

// Only the host selects the identities, ledger and independently reopened archive.
export type Authority = Trust & {
	lookup: () => Submission | undefined;
	reopen: () => Registration | undefined;
};

function sessionDirectory(path: string) {
	const directory = realpathSync.native(path);
	assert(directory === path && lstatSync(directory).isDirectory(), "invalid_session_directory");
	return directory;
}

function registrationPin(trust: Trust, registration: string, roster: string, expiresAt: number) {
	const identity = ({ id, key }: Identity) => ({ id, pem: key.export({ type: "spki", format: "pem" }) });
	return pinOf({
		owner: identity(trust.owner),
		reviewer: identity(trust.reviewer),
		directory: sessionDirectory(trust.directory),
		ledger: trust.ledger.id,
		registration,
		roster,
		expiresAt,
	});
}

function message(role: Role, pin: string) {
	const intent =
		role === "owner"
			? "Authorize one A under the registered limits, then one B only if A passes."
			: "I independently reviewed the registered materials for A and B.";
	return Buffer.from(`personal-rsi/gepa-preflight/v1/${role}/${pin}\n${intent}\n`);
}

/** Bytes for the two detached Ed25519 signatures. Private keys stay with their respective signers. */
export function registrationMessage(trust: Trust, { registration, roster, expiresAt }: Request, role: Role) {
	return message(role, registrationPin(trust, pinOf(registration), pinOf(roster), expiresAt));
}

function stopped(...missing: string[]) {
	return { status: "not_run" as const, missing };
}

/** Check the private submission and both independent claims without exposing any case or archive details. */
export function preflight(authority?: Authority, now = Date.now()) {
	if (!authority)
		return stopped("independent_roles", "signed_registration", "fresh_roster", "archive", "custodian_ledger");

	let stage = "independent_roles";
	try {
		const { owner, reviewer, ledger } = authority;
		if (
			!owner.id.trim() ||
			!reviewer.id.trim() ||
			owner.id.trim() === reviewer.id.trim() ||
			owner.key.type !== "public" ||
			reviewer.key.type !== "public" ||
			owner.key.asymmetricKeyType !== "ed25519" ||
			reviewer.key.asymmetricKeyType !== "ed25519" ||
			owner.key.equals(reviewer.key)
		)
			return stopped(stage);

		stage = "signed_registration";
		const submission = authority.lookup();
		if (!submission) return stopped(stage);
		const { registration, roster, expiresAt, signatures } = submission;
		if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(expiresAt) || now >= expiresAt)
			return stopped("expired");
		checkRegistration(registration);
		if (registration.kind !== "formal") return stopped(stage);
		const registered = pinOf(registration);

		stage = "fresh_roster";
		checkRoster(roster);
		const rosterPin = pinOf(roster);
		if (registration.roster !== rosterPin) return stopped(stage);
		const claims = materials(roster);
		stage = "session_directory";
		const pin = registrationPin(authority, registered, rosterPin, expiresAt);
		for (const role of ["owner", "reviewer"] as const) {
			stage = `${role}_signature`;
			const signature = Buffer.from(signatures[role], "base64");
			if (
				signature.toString("base64") !== signatures[role] ||
				!verify(null, message(role, pin), authority[role].key, signature)
			)
				return stopped(stage);
		}

		stage = "archive";
		const reopened = authority.reopen();
		if (!reopened || reopened === registration || pinOf(reopened) !== registered) return stopped(stage);

		stage = "custodian_ledger";
		const directory = sessionDirectory(authority.directory);
		const missing: string[] = [];
		for (const side of ["a", "b"] as const) {
			const state = checkLedger(ledger, directory, claims[side]);
			if (state !== "available") missing.push(`ledger_${side}_${state}`);
		}
		return missing.length ? stopped(...missing) : { status: "ready" as const, pin };
	} catch {
		// Custodian errors can include private paths, identifiers or assertion diffs.
		return stopped(stage);
	}
}
