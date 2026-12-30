// Ephemeral signers, example data and empty temporary ledgers. No real registration or execution.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { materials } from "../scripts/rsi/gepa-funsearch/independence.ts";
import {
	type Authority,
	preflight,
	registrationMessage,
	type Submission,
} from "../scripts/rsi/gepa-funsearch/preflight.ts";
import { pinOf } from "../scripts/rsi/gepa-funsearch/registration.ts";
import { exampleRegistration } from "../scripts/rsi/gepa-funsearch/rehearsal.ts";
import { specimens } from "../scripts/rsi/gepa-funsearch/specimens.ts";
import { checkLedger, createLedger, recordRevocation, reserve } from "../src/evolution/holdouts.ts";

function fixture(t: TestContext) {
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "gepa-preflight-")));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const directory = join(dir, "session");
	mkdirSync(directory);
	const owner = generateKeyPairSync("ed25519");
	const reviewer = generateKeyPairSync("ed25519");
	const batch = specimens("pass");
	const { roster } = batch;
	const sample = exampleRegistration(batch, pinOf("test-worker"), "pass");
	const registration = {
		...sample,
		kind: "formal" as const,
		development: { ...sample.development, archive: pinOf("test-selection-archive"), wallMs: 500 },
		evidence: { environment: pinOf("test-environment"), isolation: pinOf("test-isolation") },
	};
	const submission: Submission = { registration, roster, expiresAt: 100, signatures: { owner: "", reviewer: "" } };
	const archive = structuredClone(registration);
	const authority: Authority = {
		owner: { id: "owner", key: owner.publicKey },
		reviewer: { id: "reviewer", key: reviewer.publicKey },
		directory,
		ledger: createLedger(join(dir, "custodian.db")),
		lookup: () => submission,
		reopen: () => archive,
	};
	function approve() {
		for (const [role, signer] of [
			["owner", owner],
			["reviewer", reviewer],
		] as const) {
			const bytes = registrationMessage(authority, submission, role);
			submission.signatures[role] = sign(null, bytes, signer.privateKey).toString("base64");
		}
	}
	approve();
	return { authority, submission, archive, owner, reviewer, approve };
}

function blocked(authority: Authority, ...missing: string[]) {
	assert.deepEqual(preflight(authority, 99), { status: "not_run", missing });
}

test("a preflight pass is repeatable and leaves both external databases byte-identical", (t) => {
	const { authority, submission } = fixture(t);
	const { ledger, directory } = authority;
	const databases = () => [readFileSync(ledger.path), readFileSync(ledger.witness)];
	const before = databases();
	const result = preflight(authority, 99);
	assert.equal(result.status, "ready");
	assert.match(result.pin, /^[a-f0-9]{64}$/);
	assert.deepEqual(result, { status: "ready", pin: result.pin });
	assert.deepEqual(preflight(authority, 99), result);
	assert.deepEqual(databases(), before);
	for (const claims of Object.values(materials(submission.roster)))
		assert.equal(checkLedger(ledger, directory, claims), "available");
});

test("missing and inaccessible custody data never disclose private details", (t) => {
	assert.equal(preflight().status, "not_run");
	const { authority, submission } = fixture(t);
	const unavailable = () => {
		throw new Error(submission.roster.b.holdout);
	};
	blocked({ ...authority, lookup: () => undefined }, "signed_registration");
	blocked({ ...authority, lookup: unavailable }, "signed_registration");
	blocked({ ...authority, reopen: () => undefined }, "archive");
	blocked({ ...authority, reopen: unavailable }, "archive");
});

test("external identities and distinct Ed25519 public keys are mandatory", (t) => {
	const { authority, reviewer } = fixture(t);
	for (const id of [" ", " owner "])
		blocked({ ...authority, reviewer: { ...authority.reviewer, id } }, "independent_roles");
	for (const key of [authority.owner.key, reviewer.privateKey, generateKeyPairSync("ed448").publicKey])
		blocked({ ...authority, reviewer: { ...authority.reviewer, key } }, "independent_roles");
	blocked({ ...authority, reviewer: { ...authority.reviewer, id: "other" } }, "owner_signature");
	blocked({ ...authority, ledger: { ...authority.ledger, id: "other" } }, "owner_signature");
});

test("the owner authorizes conditional A then B, and neither signature can stand in for the other role", (t) => {
	const { authority, submission, owner, approve } = fixture(t);
	const consent = registrationMessage(authority, submission, "owner");
	assert.match(consent.toString(), /Authorize one A under the registered limits, then one B only if A passes/);
	const review = registrationMessage(authority, submission, "reviewer");
	submission.signatures.owner = sign(null, review, owner.privateKey).toString("base64");
	blocked(authority, "owner_signature");
	approve();
	submission.signatures.reviewer = submission.signatures.owner;
	blocked(authority, "reviewer_signature");
	approve();
	submission.signatures.reviewer += "!";
	blocked(authority, "reviewer_signature");
});

test("expiry is exclusive and cannot be extended without fresh approval", (t) => {
	const { authority, submission } = fixture(t);
	for (const now of [-1, 100, 101, NaN])
		assert.deepEqual(preflight(authority, now), { status: "not_run", missing: ["expired"] });
	submission.expiresAt = 101;
	blocked(authority, "owner_signature");
	submission.expiresAt = 101.5;
	blocked(authority, "expired");
});

test("even dual signatures cannot authorize a synthetic registration or invalid protocol", (t) => {
	const { authority, submission, approve } = fixture(t);
	const original = submission.registration;
	submission.registration = exampleRegistration(specimens("pass"), pinOf("test-worker"), "pass");
	approve();
	blocked(authority, "signed_registration");
	submission.registration = original;
	submission.registration.protocol = pinOf("changed-protocol");
	approve();
	blocked(authority, "signed_registration");
});

test("private roster changes require a matching registration, fresh signatures and valid exclusions", (t) => {
	const { authority, submission, approve } = fixture(t);
	submission.roster.excluded.push(pinOf("another-exclusion"));
	approve();
	blocked(authority, "fresh_roster");
	submission.registration.roster = pinOf(submission.roster);
	blocked(authority, "owner_signature");
	submission.roster.excluded.push(submission.roster.a.cases[0].source);
	submission.registration.roster = pinOf(submission.roster);
	approve();
	blocked(authority, "fresh_roster");
});

test("the entire version must match both signatures and the independently reopened archive", (t) => {
	const { authority, submission, archive, approve } = fixture(t);
	submission.registration.development.humanMinutes++;
	blocked(authority, "owner_signature");
	approve();
	blocked(authority, "archive");
	archive.development.humanMinutes++;
	archive.b.labels = pinOf("changed-labels");
	blocked(authority, "archive");
});

test("the custodian checks A and B separately, including practice sources and evaluation provenance", (t) => {
	const { authority, submission } = fixture(t);
	const { ledger, directory } = authority;
	const { a, b } = submission.roster;
	reserve(ledger, directory, "prior-practice", [b.groups[0].practice[0].lineage], 1);
	blocked(authority, "ledger_b_spent");
	reserve(ledger, directory, "prior-A", [a.cases[0].releasePair], 2);
	blocked(authority, "ledger_a_spent", "ledger_b_spent");
	const fresh = fixture(t);
	const group = fresh.submission.roster.b.groups[0];
	reserve(fresh.authority.ledger, fresh.authority.directory, "prior-evaluation", [group.evaluation[0].source], 1);
	blocked(fresh.authority, "ledger_b_spent");
});

test("pending revocation, missing witness and in-session ledgers all block the preflight", (t) => {
	const { authority, approve } = fixture(t);
	const { ledger, directory } = authority;
	recordRevocation(ledger, directory, "earlier", "before", "blocked", []);
	blocked(authority, "ledger_a_pending", "ledger_b_pending");
	unlinkSync(ledger.witness);
	blocked(authority, "custodian_ledger");
	authority.ledger = createLedger(join(directory, "local.db"));
	approve();
	blocked(authority, "custodian_ledger");
});
