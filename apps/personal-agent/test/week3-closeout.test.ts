// Synthetic custody lives in a unique temporary directory and uses ephemeral, untrusted keys.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { groupUpgrades } from "../scripts/npm-p0/week3/screen-groups.ts";
import {
	type Budget,
	type Input,
	model,
	plan,
	reserve,
	validateRoster,
} from "../scripts/npm-p0/week3-closeout/plan.ts";
import type { Answer, Evidence } from "../scripts/npm-p0/week3-closeout/review.ts";
import {
	approval,
	type Context,
	deck,
	digest,
	message,
	preflight,
	prepare,
	seal,
	shortlist,
	verifySeal,
} from "../scripts/npm-p0/week3-closeout/seal.ts";
import { locations } from "../scripts/npm-p0/week3-solo/locations.ts";

function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "w3c-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	mkdirSync(join(dir, "blobs"));
	function put(name: string, data: unknown) {
		const raw = JSON.stringify(data);
		writeFileSync(join(dir, name), raw);
		return digest(raw);
	}
	function artifact(content: string) {
		const ref = digest(content);
		writeFileSync(join(dir, "blobs", ref), content);
		return ref;
	}
	const batch = "synthetic";
	const at = new Date(Date.now() - 1000).toISOString();
	const integrity = (s: string) => `sha512-${createHash("sha512").update(s).digest("base64")}`;
	const queue = Array.from({ length: 24 }, (_, i) => ({
		id: `sample-${i}`,
		repo: `fixture/${i}`,
		upstream: `library/${i % 8}`,
		package: `lib-${i % 8}`,
		from: "1.0.0",
		to: "2.0.0",
		exposure: "metadata" as const,
		source: "synthetic",
		sha: "a".repeat(40),
		upgrade: "b".repeat(40),
		cutoff: at,
		license: "MIT",
		check: "tsconfig.json",
		sourceDigest: artifact(`src${i}`),
		oldLock: artifact(`old${i}`),
		targetLock: artifact(`new${i}`),
		oldIntegrity: integrity("old-pkg"),
		targetIntegrity: integrity("new-pkg"),
		checkDigest: artifact("check"),
		transitive: 0,
	}));
	const ctx: Context = {
		batch,
		kind: "synthetic",
		queue,
		groups: queue.map((c, i) => ({ id: c.id, group: queue[i % 8].id, developmentOnly: false })),
		implementation: { code: digest("temp"), lock: digest("dependency") },
	};
	put(
		"settings.json",
		queue.map((c) => ({
			caseId: c.id,
			environment: artifact("env"),
			commands: artifact("cmd"),
			oldPackage: artifact("old-pkg"),
			newPackage: artifact("new-pkg"),
			releases: artifact("release"),
		})),
	);
	prepare(ctx, dir);
	const inputs: Input[] = readFileSync(join(dir, "inputs.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((s) => JSON.parse(s));
	const keys = { owner: generateKeyPairSync("ed25519"), reviewer: generateKeyPairSync("ed25519") };
	const role = (name: keyof typeof keys) => ({
		id: name,
		key: keys[name].publicKey.export({ format: "pem", type: "spki" }),
	});
	const trust = { batch, owner: role("owner"), reviewer: role("reviewer") };
	const pin = put("trust.json", trust);
	const budget: Budget = {
		batch,
		model,
		quotedAt: at,
		expires: new Date(Date.now() + 600000).toISOString(),
		maxInputTokens: 128,
		inputMicroPerMillion: 1000000,
		outputMicroPerMillion: 2000000,
		capMicroCny: 500000,
	};
	put("budget.json", budget);
	put("custody.json", {
		batch,
		reviewer: "reviewer",
		at,
		isolation: "synthetic",
		isolationRecord: artifact("sandbox"),
		selection: "registration",
		sourceReview: "checked",
	});
	const proofs = inputs.map((item, i) => {
		const rounds = Array.from({ length: 4 }, (_, j) => ({
			version: j % 2 ? item.to : item.from,
			exit: i < 10 && j % 2 ? 1 : 0,
			signature: "load_error",
			tests: 1,
			log: artifact(`independent${i}-${j}`),
			tree: artifact(`tree${j}`),
		}));
		const record: Evidence = {
			caseId: item.caseId,
			input: digest(JSON.stringify(item)),
			basis: "other check",
			scope: "load",
			kind: "independent_check",
			artifacts: rounds.flatMap((r) => [r.log, r.tree]),
			rounds,
		};
		return { caseId: item.caseId, evidence: artifact(JSON.stringify(record)), publicLog: artifact(`public${i}`) };
	});
	put("proofs.json", proofs);
	deck(ctx, dir);
	const answers: Answer[] = inputs.map((row, i) => ({
		caseId: row.caseId,
		input: digest(JSON.stringify(row)),
		evidence: proofs[i].evidence,
		at,
		review: "signed",
		reviewer: "reviewer",
		scope: "load",
		reason: "evidence",
		counterevidence: "limited",
		versions: "verified",
		dispute: "none",
		original: "",
		resolution: "",
		outcome: i < 10 ? "regression" : i < 20 ? "passed" : "insufficient",
		complete: ["call"],
		sites:
			i < 8
				? [
						{
							file: "x.ts",
							line: 2,
							column: 4,
							kind: "call",
							scope: "production",
							entry: row.package,
							exportName: "parse",
							alias: "run",
							members: [],
						},
					]
				: [],
	}));
	function save() {
		writeFileSync(join(dir, "labels.jsonl"), answers.map((a) => JSON.stringify(a)).join("\n"));
	}
	save();
	function approve() {
		const { statement } = approval(ctx, dir, pin, Date.now());
		for (const name of ["owner", "reviewer"] as const)
			writeFileSync(join(dir, `${name}.sig`), sign(null, message(name, statement), keys[name].privateKey));
	}
	return {
		dir,
		ctx,
		save,
		approve,
		answers,
		pin,
		put,
		proofs,
		budget,
		inputs,
		trust,
		signOwner: (statement: ReturnType<typeof approval>["statement"]) =>
			writeFileSync(join(dir, "owner.sig"), sign(null, message("owner", statement), keys.owner.privateKey)),
		check: () => approval(ctx, dir, pin, Date.now()),
	};
}

test("24 synthetic cases seal once and replay only against an independent root", (t) => {
	const f = fixture(t);
	assert.deepEqual(f.check().statement.totals, { regression: 10, passed: 10, insufficient: 4, completeCalls: 8 });
	f.approve();
	const root = seal(f.ctx, f.dir, f.pin);
	assert.deepEqual(verifySeal(f.ctx, f.dir, f.pin, root), {
		batch: "synthetic",
		kind: "synthetic",
		root,
		verified: true,
	});
	assert.throws(() => seal(f.ctx, f.dir, f.pin), /already_sealed/);
	for (const key of ["code", "lock"]) {
		const ctx = { ...f.ctx, implementation: { ...f.ctx.implementation, [key]: digest("drift") } };
		assert.throws(() => verifySeal(ctx, f.dir, f.pin, root), /invalid_reviewer_signature/);
	}
	const checksums = f.put("checksums.json", { rewritten: true });
	f.put("freeze.json", { checksums });
	assert.throws(() => verifySeal(f.ctx, f.dir, f.pin, root), /external_root/);
});

test("partial, import-only and pending records cannot fill the quota", (t) => {
	const f = fixture(t);
	const original = f.answers[0];
	for (const [patch, reason] of [
		[{ review: "pending" }, /pending/],
		[{ dispute: "open" }, /unresolved/],
		[{ dispute: "resolved" }, /missing_assertion/],
		[{ reviewer: "owner" }, /wrong_reviewer/],
		[{ evidence: digest("stale") }, /stale_evidence/],
		[{ input: digest("other") }, /stale_input/],
		[{ complete: [] }, /strata/],
		[{ sites: [{ ...original.sites[0], kind: "import" }] }, /strata/],
		[{ outcome: "insufficient" }, /strata/],
	] as const) {
		f.answers[0] = { ...original };
		Object.assign(f.answers[0], patch);
		f.save();
		assert.throws(f.check, reason);
	}
	f.answers[0] = f.answers[1];
	f.save();
	assert.throws(f.check, /unexpected_label/);
	f.answers.pop();
	f.save();
	assert.throws(f.check, /label_count/);
});

test("shared public logs cannot be reused as independent evidence", (t) => {
	const f = fixture(t);
	const evidence: Evidence = JSON.parse(readFileSync(join(f.dir, "blobs", f.proofs[0].evidence), "utf8"));
	f.proofs[0].publicLog = evidence.rounds[1].log;
	f.put("proofs.json", f.proofs);
	const file = join(f.dir, "packets.json");
	const packets = JSON.parse(readFileSync(file, "utf8"));
	packets[0].publicLog = evidence.rounds[1].log;
	f.put("packets.json", packets);
	assert.throws(f.check, /shared_log/);
});

test("owner and reviewer are distinct and cannot sign on behalf of one another", (t) => {
	const f = fixture(t);
	f.approve();
	writeFileSync(join(f.dir, "reviewer.sig"), readFileSync(join(f.dir, "owner.sig")));
	assert.throws(() => preflight(f.ctx, f.dir, f.pin, Date.now()), /invalid_reviewer_signature/);
	const replacement = f.put("trust.json", { ...f.trust, reviewer: f.trust.owner });
	assert.throws(f.check, /trust_anchor/);
	assert.throws(() => approval(f.ctx, f.dir, replacement, Date.now()), /self_review/);
});

test("closed, expired, underfunded and reused authorizations fail", (t) => {
	const { ctx, budget } = fixture(t);
	assert.equal(reserve(budget, ctx.batch, Date.now()), 96 * (128 + 4096));
	for (const patch of [{ batch: "old" }, { expires: budget.quotedAt }, { capMicroCny: 1 }, { capMicroCny: 0 }])
		assert.throws(() => reserve({ ...budget, ...patch }, ctx.batch, Date.now()));
});

test("wrong groups, leaked labels or logs and missing cells fail preflight", (t) => {
	const f = fixture(t);
	for (const change of ["label", "log", "missing", "group"]) {
		const layout = plan(
			f.ctx.batch,
			f.inputs.map((i) => i.caseId),
		);
		assert.equal(layout.cells.length, 120);
		assert.equal(layout.rules.length, 24);
		if (change === "missing") layout.cells.pop();
		else if (change === "group") layout.cells[0].group = "C";
		else layout.cells[0].fields.push(change);
		f.put("plan.json", layout);
		assert.throws(f.check, /cell_or_access_drift/);
	}
});

test("duplicate, unregistered, oversubscribed and exposed candidates fail", (t) => {
	const { ctx, inputs, check } = fixture(t);
	assert.throws(() => validateRoster(inputs.slice(1), ctx.queue), /case_count/);
	assert.throws(() => validateRoster([inputs[1], ...inputs.slice(1)], ctx.queue), /duplicate_id/);
	assert.throws(() => validateRoster(inputs, ctx.queue.slice(1)), /unregistered/);
	ctx.groups[0].developmentOnly = true;
	assert.throws(check, /contamination/);
	ctx.queue[0].upstream = ctx.queue[1].upstream;
	assert.throws(check, /library_quota/);
});

test("a partial review can include reserves but cannot issue a plan or be sealed", (t) => {
	const f = fixture(t);
	const folder = join(f.dir, "short");
	mkdirSync(folder);
	const item = f.inputs[23];
	const settings = JSON.parse(readFileSync(join(f.dir, "settings.json"), "utf8"));
	f.put("short/settings.json", [settings[23]]);
	f.put("short/proofs.json", [f.proofs[23]]);
	mkdirSync(join(folder, "blobs"));
	const proof = f.proofs[23];
	const record: Evidence = JSON.parse(readFileSync(join(f.dir, "blobs", proof.evidence), "utf8"));
	for (const ref of [
		item.checkDigest,
		item.oldPackage,
		item.newPackage,
		item.oldLock,
		item.targetLock,
		item.environment,
		item.commands,
		item.releases,
		item.sourceDigest,
		proof.evidence,
		proof.publicLog,
		...record.artifacts,
	]) {
		writeFileSync(join(folder, "blobs", ref), readFileSync(join(f.dir, "blobs", ref)));
	}
	shortlist(f.ctx, folder);
	deck(f.ctx, folder);
	assert.equal(JSON.parse(readFileSync(join(folder, "packets.json"), "utf8"))[0].input, record.input);
	assert.throws(() => prepare(f.ctx, folder), /case_count/);
	assert.throws(() => seal(f.ctx, folder, f.pin));
});

test("cross-role exposure and matching migrations contaminate a connected group", (t) => {
	const f = fixture(t);
	const first = f.ctx.queue[0];
	const second = { ...f.ctx.queue[1], upstream: first.repo };
	const third = { ...f.ctx.queue[2], package: second.package };
	const rows = groupUpgrades([first, second, third], { repositories: new Set([first.upstream]), packages: new Set() });
	assert(rows.every((r) => r.group === first.id && r.developmentOnly));
});

test("reject stale approvals, malformed locations, and changed lock bytes", (t) => {
	const f = fixture(t);
	f.approve();
	f.answers[0].reason = "updated reasoning";
	f.save();
	assert.throws(() => seal(f.ctx, f.dir, f.pin), /invalid_reviewer_signature/);
	const site = f.answers[0].sites[0];
	Object.assign(site, { members: "" });
	f.save();
	assert.throws(f.check, /site_members/);
	writeFileSync(join(f.dir, "blobs", f.inputs[0].targetLock), "replacement");
	assert.throws(f.check, /evidence_drift/);
});

test("solo needs human blind decisions, a separate batch, and the owner's signature", (t) => {
	const f = fixture(t);
	const ctx: Context = { ...f.ctx, kind: "synthetic-solo" };
	const pin = f.put("trust.json", { batch: ctx.batch, owner: f.trust.owner });
	const check = () => approval(ctx, f.dir, pin, Date.now());
	assert.throws(check, /human_ballot/);
	const at = f.answers[0].at;
	f.put("custody.json", {
		batch: ctx.batch,
		reviewer: "owner",
		at,
		isolation: "test",
		isolationRecord: digest("sandbox"),
		sourceReview: "test",
		selection: "test",
	});
	for (const a of f.answers)
		Object.assign(a, {
			origin: "owner",
			reviewer: "owner",
			resolution: "checked",
			blind: {
				at,
				outcome: a.outcome,
				reason: "checked",
				versions: "verified",
				scope: "relevant",
				locations: "complete",
			},
		});
	f.save();
	assert.throws(() => approval(f.ctx, f.dir, pin, Date.now()), /reviewer_required/);
	assert.throws(() => seal(ctx, f.dir, pin));
	const statement = check().statement;
	Object.assign(f.answers[0], { origin: "ai" });
	f.save();
	assert.throws(check, /human_ballot/);
	Object.assign(f.answers[0], { origin: "owner" });
	f.save();
	f.signOwner(statement);
	const root = seal(ctx, f.dir, pin);
	assert(verifySeal(ctx, f.dir, pin, root).verified);
	assert.throws(() => verifySeal(f.ctx, f.dir, pin, root), /reviewer_required/);
});

test("location hints preserve aliases, shadowing and imports without granting exhaustive credit", () => {
	const result = locations({
		caseId: "sample",
		package: "lib",
		snapshot: "v1",
		files: [
			{ file: "test/a.ts", source: "import {parse as p} from 'lib'; p(1); function run(p: Function){p(2)}" },
			{ file: "src/b.js", source: "const csv=require('lib/sync'); csv.parse('hello')" },
		],
	});
	assert.deepEqual(
		result.sites.filter((s) => s.kind === "call").map((s) => [s.entry, s.alias, s.exportName, s.members, s.scope]),
		[
			["lib", "p", "parse", [], "test"],
			["lib/sync", "csv", "*", ["parse"], "production"],
		],
	);
});
