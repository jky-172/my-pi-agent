// Offline-only boundary tests. No download, live session, prediction launcher or formal ledger.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encode, filePin, put, read } from "../scripts/rsi/archive.ts";
import { openLabels, openPlan, prepare, reviewLabels, synthetic } from "../scripts/rsi/validation/private.ts";
import { calculate } from "../scripts/rsi/validation/report.ts";
import { classify, screen } from "../scripts/rsi/validation/screen.ts";
import { material } from "../scripts/rsi/week8/material.ts";
import { hash } from "../src/evolution/validation.ts";

const contacts: Parameters<typeof classify>[1] = {
	status: "partial_development_contacts_only",
	prs: [{ repo: "past/client", url: "https://github.com/past/client/pull/1" }],
	refs: [{ repo: "past/client", upstream: "past/lib", packageName: "past", sha: "old" }],
	aliases: ["past/alias"],
	identities: [{ current: "past/renamed" }],
};

function sample(i: number) {
	const { inputs } = material();
	const { client, name, before, after } = inputs[i];
	const upstream = `org/${name}`,
		repo = `owner/${name}`;
	const url = `https://github.com/${repo}/pull/1`;
	const raw = JSON.stringify([
		{
			id: i + 1,
			draft: false,
			prerelease: false,
			tag_name: "v2.0.0",
			published_at: "2024-02-01",
			body: "update",
			html_url: `https://github.com/${upstream}/releases/tag/v2.0.0`,
		},
	]);
	const row: Parameters<typeof classify>[0][number] = {
		repo,
		origin: repo,
		upstream,
		url,
		package: name,
		from: "1.0.0",
		to: "2.0.0",
		cutoff: "2024-02-02",
		client,
		before,
		after,
		sides: [client.snapshot, hash(repo)].map((archive) => ({
			archive,
			sha: archive.slice(0, 40),
			lock: hash(archive),
			integrity: hash(archive),
		})) as Parameters<typeof classify>[0][number]["sides"],
		pages: [
			{
				url: `https://api.github.com/repos/${upstream}/releases?per_page=100&page=1`,
				at: "2024-02-02",
				raw,
				sha256: hash(raw),
			},
		],
		gap: null,
	};
	return row;
}

test("repository alias, duplicated source and cross-role origin block a whole connected group", () => {
	const [a, b, c, d] = [0, 1, 2, 3].map(sample);
	a.repo = "Past/RENAMED";
	b.client.files = a.client.files.map((f) => ({ ...f, file: "renamed.ts" }));
	c.origin = b.upstream;
	const result = classify([a, b, c, d], contacts);
	for (const item of result.slice(0, 3)) assert(item.reasons.includes("development_group"));
	assert.deepEqual(result[3].reasons, []);
	assert.throws(() => classify([d], { ...contacts, prs: [] }), /missing_contacts/);
});

test("same release pair and prior commit cannot be reused under new names", () => {
	const [a, b, c] = [0, 1, 2].map(sample);
	b.package = a.package;
	c.sides[1].sha = "old";
	const result = classify([a, b, c], contacts);
	assert(result[0].reasons.includes("shared_group"));
	assert(result[1].reasons.includes("shared_group"));
	assert(result[2].reasons.includes("prior_material"));
});

function reviewed() {
	const { inputs, labels } = material();
	return inputs.map((input) => ({
		snapshot: input.client.snapshot,
		inputSha256: hash(encode(input)),
		privateReview: {
			...labels[input.client.snapshot],
			reviewerId: "fixture",
			specification: "fixture",
			scanScope: "all",
			riskEvidence: "fixture",
			callsComplete: true,
			nonCallEvidence: ["fixture"],
			uncertainties: [] as string[],
			reviewRecord: "fixture",
		},
	}));
}

test("incomplete labels, missing control evidence, shifted rows and duplicate positions fail closed", () => {
	const { inputs } = material();
	const forms = reviewed();
	assert.deepEqual(reviewLabels(inputs, forms), material().labels);
	forms[2].privateReview.nonCallEvidence = [];
	assert.throws(() => reviewLabels(inputs, forms), /control_evidence/);
	forms[0].privateReview.uncertainties.push("unresolved");
	assert.throws(() => reviewLabels(inputs, forms), /incomplete_truth/);
	forms[0].privateReview.uncertainties = [];
	forms[0].privateReview.calls.push(forms[0].privateReview.calls[0]);
	assert.throws(() => reviewLabels(inputs, forms), /duplicate_call/);
	assert.throws(() => reviewLabels(inputs, forms.reverse()), /review_binding/);
});

test("screen retains all failures and binds private review to eligible projections only", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rsi-screen-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const records = [0, 1, 2, 3].map((i) => {
		const folder = join(dir, String(i));
		mkdirSync(folder);
		const row = sample(i);
		if (i === 3) {
			row.pages = [];
			row.gap = "missing";
		}
		put(folder, "material.json", row);
		return { pin: filePin(folder, "material.json"), request: row.url };
	});
	put(dir, "index.json", { mode: "fetch", records: [...records, { request: "missing", blocked: "source_gap" }] });
	put(dir, "development-contacts.json", contacts);
	const folder = join(dir, "screen");
	const pin = filePin(dir, "index.json");
	const contactsPin = filePin(dir, "development-contacts.json");
	assert.throws(() => screen(dir, pin, dir, hash("wrong"), folder), /contacts_drift/);
	const result = screen(dir, pin, dir, contactsPin, folder);
	assert.equal(result.pending, 3);
	assert.equal(result.blocked, 2);
	const reviewDir = join(dir, "vault");
	mkdirSync(reviewDir);
	const name = `review-${result.pin}.json`;
	const blank = join(folder, "review");
	const form = read<{ pin: string; forms: ReturnType<typeof reviewed> }>(blank, name);
	assert.throws(() => prepare(folder, result.pin, blank, 2, 1, join(dir, "bad")), /review_evidence/);
	for (const [i, row] of form.forms.entries()) row.privateReview = reviewed()[i].privateReview;
	put(reviewDir, name, form);
	const out = join(dir, "experiment");
	assert.throws(() => prepare(folder, result.pin, reviewDir, 1, 2, out), /positive_drift/);
	const frozen = prepare(folder, result.pin, reviewDir, 2, 1, out);
	const plan = openPlan(out, frozen);
	assert(!encode(plan).includes("reviewerId"));
	assert.equal(Object.keys(openLabels(out, plan)).length, 3);
	appendFileSync(join(folder, "inputs.json"), " ");
	assert.throws(() => prepare(folder, result.pin, reviewDir, 2, 1, out), /archive_drift/);
});

test("unsealed predictions stop before private reads and a changed reference cannot be scored", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "rsi-private-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const out = join(dir, "synthetic");
	const pin = synthetic(out);
	const plan = openPlan(out, pin);
	appendFileSync(join(out, "private", "references.json"), " ");
	assert.throws(() => calculate(out, pin, hash("missing")), /predictions/);
	assert.throws(() => openLabels(out, plan), /archive_drift/);
	assert.throws(() => openPlan(out, hash("wrong")), /seal_drift/);
});
