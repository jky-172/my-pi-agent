// Custodian-only checks. Approval is detached from the working directory via an externally pinned role roster.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Budget, type Input, input, plan, reserve, type Settings, validateRoster } from "./plan.ts";
import { type Packet, readAnswer, readEvidence, review } from "./review.ts";
import type { Candidate } from "./screen.ts";

export type Context = {
	batch: string;
	kind: "synthetic" | "formal" | "solo" | "synthetic-solo";
	queue: Candidate[];
	groups: { id: string; group: string; developmentOnly: boolean }[];
	implementation: Record<string, string>;
};
type Role = { id: string; key: string };
type Trust = { batch: string; owner: Role; reviewer?: Role };
type Setting = Settings & { caseId: string };
type Proof = { caseId: string; evidence: string; publicLog: string | null };
const encode = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`;

export function digest(raw: Buffer | string) {
	return createHash("sha256").update(raw).digest("hex");
}

export function store(dir: string, name: string, data: string) {
	writeFileSync(join(dir, name), data, { flag: "wx", flush: true });
}

function bytes(dir: string, name: string) {
	const p = join(dir, name);
	assert(lstatSync(p).isFile(), "not_regular");
	return readFileSync(p);
}

function load<T>(dir: string, name: string): T {
	return JSON.parse(bytes(dir, name).toString("utf8"));
}

function rows<T>(dir: string, name: string): T[] {
	return bytes(dir, name)
		.toString("utf8")
		.trimEnd()
		.split(/\r?\n/)
		.map((s) => JSON.parse(s));
}

function blob(dir: string, ref: string) {
	assert.match(ref, /^[0-9a-f]{64}$/, "invalid_digest");
	assert(lstatSync(join(dir, "blobs")).isDirectory(), "blob_store");
	const raw = bytes(dir, join("blobs", ref));
	assert(raw.length && digest(raw) === ref, "evidence_drift");
	return raw;
}

function makePlan(ctx: Context, inputs: Input[]) {
	const ids = inputs.map((i) => i.caseId);
	const groups = ids.map((id) => {
		const row = ctx.groups.find((g) => g.id === id);
		assert(row && !row.developmentOnly, "contamination");
		return { id, group: row.group };
	});
	return { groups, plan: plan(ctx.batch, ids) };
}

function registeredInputs(ctx: Context, dir: string) {
	const settings = load<Setting[]>(dir, "settings.json");
	const inputs = settings.map((s) => {
		const candidate = ctx.queue.find((c) => c.id === s.caseId);
		assert(candidate, "unregistered");
		return input(candidate, s);
	});
	assert(inputs.length > 0, "empty_review");
	assert.deepEqual(
		inputs.map((i) => i.caseId),
		ctx.queue.filter((c) => inputs.some((i) => i.caseId === c.id)).map((c) => c.id),
		"registration_order",
	);
	return inputs;
}

/** Review any registered subset, including reserves, without issuing a plan. */
export function shortlist(ctx: Context, dir: string) {
	const inputs = registeredInputs(ctx, dir);
	store(dir, "review-inputs.jsonl", inputs.map((i) => `${JSON.stringify(i)}\n`).join(""));
}

/** Keep labels, private checks and grouping out of the execution input. */
export function prepare(ctx: Context, dir: string) {
	const inputs = registeredInputs(ctx, dir);
	validateRoster(inputs, ctx.queue);
	const layout = makePlan(ctx, inputs);
	store(dir, "inputs.jsonl", inputs.map((i) => `${JSON.stringify(i)}\n`).join(""));
	store(dir, "groups.json", encode(layout.groups));
	store(dir, "plan.json", encode(layout.plan));
}

function material(dir: string, ctx: Context) {
	const inputs = rows<Input>(dir, "inputs.jsonl");
	const libraries = validateRoster(inputs, ctx.queue);
	const layout = makePlan(ctx, inputs);
	assert.deepEqual(load(dir, "groups.json"), layout.groups, "wrong_groups");
	assert.deepEqual(load(dir, "plan.json"), layout.plan, "cell_or_access_drift");
	return { libraries, packets: packetsFor(dir, inputs) };
}

function packetsFor(dir: string, inputs: Input[]) {
	const proofs = load<Proof[]>(dir, "proofs.json");
	assert.deepEqual(
		proofs.map((r) => r.caseId),
		inputs.map((i) => i.caseId),
		"proof_order",
	);
	const packets: Packet[] = inputs.map((r, i) => {
		for (const hash of [
			r.environment,
			r.commands,
			r.releases,
			r.sourceDigest,
			r.checkDigest,
			r.oldLock,
			r.targetLock,
		])
			blob(dir, hash);
		for (const [hash, integrity] of [
			[r.oldPackage, r.oldIntegrity],
			[r.newPackage, r.targetIntegrity],
		]) {
			const raw = blob(dir, hash);
			assert.equal(`sha512-${createHash("sha512").update(raw).digest("base64")}`, integrity, "package_integrity");
		}
		const { publicLog, evidence } = proofs[i];
		if (publicLog !== null) blob(dir, publicLog);
		const record = readEvidence(blob(dir, evidence));
		const ref = digest(JSON.stringify(r));
		assert(record.caseId === r.caseId && record.input === ref, "foreign_evidence");
		for (const artifact of record.artifacts) blob(dir, artifact);
		return { caseId: r.caseId, package: r.package, from: r.from, to: r.to, input: ref, evidence, publicLog };
	});
	return packets;
}

/** Export a blank review deck after verifying private evidence references. */
export function deck(ctx: Context, dir: string) {
	if (existsSync(join(dir, "review-inputs.jsonl"))) {
		assert(!existsSync(join(dir, "inputs.jsonl")), "mixed_decks");
		const inputs = registeredInputs(ctx, dir);
		assert.deepEqual(rows(dir, "review-inputs.jsonl"), inputs, "changed_shortlist");
		store(dir, "packets.json", encode(packetsFor(dir, inputs)));
		return;
	}
	store(dir, "packets.json", encode(material(dir, ctx).packets));
}

function identity(role: Role) {
	assert(role.id.trim() && role.key.startsWith("-----BEGIN PUBLIC KEY-----"), "identity");
	const key = createPublicKey(role.key);
	assert.equal(key.asymmetricKeyType, "ed25519");
	return key;
}

export function signers(ctx: Context) {
	return ctx.kind === "solo" || ctx.kind === "synthetic-solo"
		? (["owner"] as const)
		: (["reviewer", "owner"] as const);
}

function validateBlind(row: unknown) {
	// The solo form records the initial decision before revealing any suggestion.
	const a = readAnswer(row);
	assert(
		"origin" in a && a.origin === "owner" && "blind" in a && a.blind && typeof a.blind === "object",
		"human_ballot",
	);
	const b = a.blind;
	assert(
		"outcome" in b && (b.outcome === "regression" || b.outcome === "passed" || b.outcome === "insufficient"),
		"blind_outcome",
	);
	assert(
		"versions" in b &&
			b.versions === "verified" &&
			"locations" in b &&
			(b.locations === "complete" || b.locations === "partial"),
		"blind_checks",
	);
	assert("at" in b && typeof b.at === "string" && Date.parse(b.at) <= Date.parse(a.at), "blind_time");
	assert(
		"scope" in b &&
			(b.scope === "relevant" || b.scope === "gap") &&
			"reason" in b &&
			typeof b.reason === "string" &&
			b.reason.trim(),
		"blind_basis",
	);
	assert(a.resolution.trim(), "comparison_required");
	if (a.outcome !== b.outcome) assert(a.dispute === "resolved", "changed_decision");
	if (b.locations === "partial") assert(!a.complete.includes("call"), "partial_call");
	if (a.outcome !== "insufficient") assert(b.scope === "relevant", "irrelevant_check");
	return a;
}

/** Bind the whole reviewed set to the implementation, plan, evidence, quote and declared custody scope. */
export function approval(ctx: Context, dir: string, trustPin: string, now: number) {
	const raw = bytes(dir, "trust.json");
	assert.equal(digest(raw), trustPin, "trust_anchor");
	const trust: Trust = JSON.parse(raw.toString("utf8"));
	assert.equal(trust.batch, ctx.batch, "wrong_batch");
	const owner = identity(trust.owner);
	const solo = signers(ctx).length === 1;
	if (solo) assert.deepEqual(Object.keys(trust).sort(), ["batch", "owner"], "solo_roster");
	const person = solo ? trust.owner : trust.reviewer;
	assert(person, "reviewer_required");
	const reviewer = solo ? owner : identity(person);
	if (!solo) assert(trust.owner.id !== person.id && !owner.equals(reviewer), "self_review");
	const { libraries, packets } = material(dir, ctx);
	assert.deepEqual(load(dir, "packets.json"), packets, "changed_packets");
	const labels = rows(dir, "labels.jsonl").map(solo ? validateBlind : readAnswer);
	const totals = review(packets, labels, person.id, (hash) => readEvidence(blob(dir, hash)), now);
	assert(
		totals.regression === 10 && totals.passed === 10 && totals.insufficient === 4 && totals.completeCalls >= 8,
		"strata",
	);
	const budget = load<Budget>(dir, "budget.json");
	const reserved = reserve(budget, ctx.batch, now);
	const custody = load<{
		batch: string;
		reviewer: string;
		isolation: string;
		sourceReview: string;
		selection: string;
		isolationRecord: string;
		at: string;
	}>(dir, "custody.json");
	blob(dir, custody.isolationRecord);
	assert(
		custody.batch === ctx.batch &&
			custody.reviewer === person.id &&
			custody.isolation.trim() &&
			custody.sourceReview.trim() &&
			custody.selection.trim(),
		"independent_custody",
	);
	assert(
		Date.parse(custody.at) <= now && labels.every((l) => Date.parse(l.at) <= Date.parse(custody.at)),
		"custody_date",
	);
	const files: Record<string, string> = {};
	for (const name of [
		"inputs.jsonl",
		"groups.json",
		"plan.json",
		"budget.json",
		"proofs.json",
		"packets.json",
		"labels.jsonl",
		"custody.json",
		"trust.json",
	]) {
		files[name] = digest(bytes(dir, name));
	}
	return {
		statement: {
			batch: ctx.batch,
			kind: ctx.kind,
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			implementation: ctx.implementation,
			files,
			libraries,
			totals,
			budget,
			reserved,
		},
		owner,
		reviewer,
	};
}

export function message(role: "owner" | "reviewer", statement: ReturnType<typeof approval>["statement"]) {
	return Buffer.from(`npm-p0/${role}/${statement.batch}/${digest(encode(statement))}\n`);
}

/** Check detached human approvals before creating or verifying a write-once seal. */
export function preflight(ctx: Context, dir: string, trustPin: string, now: number) {
	const data = approval(ctx, dir, trustPin, now);
	const signatures: Record<string, string> = {};
	for (const role of signers(ctx)) {
		const sig = bytes(dir, `${role}.sig`);
		assert(verify(null, message(role, data.statement), data[role], sig), `invalid_${role}_signature`);
		signatures[role] = digest(sig);
	}
	return { statement: data.statement, checksums: encode(data.statement), signatures };
}

export function seal(ctx: Context, dir: string, trustPin: string) {
	assert(!existsSync(join(dir, "freeze.json")) && !existsSync(join(dir, "checksums.json")), "already_sealed");
	const now = Date.now();
	const { checksums, signatures } = preflight(ctx, dir, trustPin, now);
	const manifest = encode({ batch: ctx.batch, at: now, kind: ctx.kind, checksums: digest(checksums), signatures });
	store(dir, "checksums.json", checksums);
	store(dir, "freeze.json", manifest);
	return digest(manifest);
}

export function verifySeal(ctx: Context, dir: string, trustPin: string, root: string) {
	const raw = bytes(dir, "freeze.json");
	assert.equal(digest(raw), root, "external_root");
	const { at } = JSON.parse(raw.toString("utf8"));
	assert(Number.isSafeInteger(at) && at <= Date.now(), "seal_date");
	const { checksums, signatures } = preflight(ctx, dir, trustPin, at);
	assert.equal(digest(bytes(dir, "checksums.json")), digest(checksums), "manifest_drift");
	assert.deepEqual(
		JSON.parse(raw.toString("utf8")),
		{ batch: ctx.batch, at, kind: ctx.kind, checksums: digest(checksums), signatures },
		"seal_drift",
	);
	return { batch: ctx.batch, kind: ctx.kind, root, verified: true };
}
