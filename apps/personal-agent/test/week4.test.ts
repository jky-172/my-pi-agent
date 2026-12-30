// No registered client input, credentials, network or owner keys are required by this suite.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "../scripts/npm-p0/week3-closeout/seal.ts";
import { checkPublic, checkStatic, query, sealPredictions, staticSeal } from "../scripts/npm-p0/week4/archive.ts";
import { batch } from "../scripts/npm-p0/week4/identity.ts";
import { journal, reserveAttempt, totals } from "../scripts/npm-p0/week4/ledger.ts";
import { evaluate } from "../scripts/npm-p0/week4/metrics.ts";
import { independent } from "../scripts/npm-p0/week4/offline.ts";
import { probe } from "../scripts/npm-p0/week4/probe.ts";
import { recovery } from "../scripts/npm-p0/week4/recovery.ts";
import { windowFor } from "../scripts/npm-p0/week4/releases.ts";
import { frozen, run, simulatePublic, simulateStatic } from "../scripts/npm-p0/week4/synthetic.ts";

const f = frozen();
const rows = f.tasks.map((t, i) => simulateStatic(f, t, i));
const runs = f.tasks.map((t, i) => simulatePublic(f, t, i, rows[i]));

test("disk reservation survives restart and settlement is idempotent", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "w4-ledger-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const open = () => journal(dir, f.budget, f.batch, f.tasks[0].caseId);
	const { pending } = open().start("first", "x", 0, Date.parse(f.budget.quotedAt));
	assert.deepEqual(open().history(), [pending]);
	assert.throws(() => open().start("lookup", "y", 1, pending.at), /blocked/);
	const receipt = { input: 2, output: 3, ms: 4, raw: "done" };
	open().settle(pending.id, receipt);
	open().settle(pending.id, receipt);
	assert.throws(() => open().settle(pending.id, { ...receipt, ms: 5 }), /receipt_changed/);
	assert.equal(open().history().length, 1);
});

test("wrapping the same stdout in a second receipt does not grant independent credit", () => {
	const logs = runs[0].logs;
	const stdout = logs[1].text;
	const raw = Buffer.from(JSON.stringify({ stdout, sha256: digest(stdout) }));
	const log = digest(raw);
	assert.equal(
		independent(
			{
				caseId: "fixture",
				input: "input",
				kind: "independent_check",
				basis: "test",
				scope: "load",
				artifacts: [log],
				rounds: [{ version: "2", exit: 1, signature: "fail", tests: 1, tree: "tree", log }],
			},
			logs,
			() => raw,
		),
		false,
	);
});

test("old grant, expired authorization and input drift fail before use", () => {
	assert.throws(() => totals(rows[0].attempts, f.budget, batch), /old_authorization/);
	assert.throws(() => totals(rows[0].attempts, { ...f.budget, expires: f.budget.quotedAt }, f.batch), /quote_time/);
	const changed = structuredClone(f);
	changed.tasks[0].source = digest("substitution");
	assert.throws(() => checkStatic(changed, rows), /static_inputs/);
	assert.throws(() => checkStatic({ ...f, root: digest("other seal") }, rows), /wrong_binding/);
});
test("a static seal gates access to the public logs, including on replay", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "w4-order-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let opened = 0;
	const open = () => {
		opened++;
		return runs;
	};
	assert.throws(() => sealPredictions(f, dir, rows, "", open, "write"));
	staticSeal(f, dir, rows, "write");
	assert.throws(() => sealPredictions(f, dir, rows, digest("bad"), open, "write"), /static_seal/);
	assert.equal(opened, 0);
	const leaked = structuredClone(rows);
	leaked[0].evidence.log = "future";
	assert.throws(() => checkStatic(f, leaked), /static_inputs/);
});
test("real child processes cannot read canary labels or future logs", () => {
	const attempts = probe();
	assert.equal(attempts.length, 6);
	assert(attempts.every((r) => r.denied.includes("labels") && r.denied.includes("future-log")));
	assert.equal(attempts.filter((r) => r.denied.includes("public-log")).length, 4);
});
test("a fourth static request cannot consume E's reserve or reset cross-stage time and charges", () => {
	const a = rows[0].attempts;
	const e = runs[0].attempts[0];
	assert.throws(() => reserveAttempt(a, f.budget, f.batch, "x", "first", "x", 0, e.at), /reserve_E/);
	assert.throws(() => totals([...a, e, e], f.budget, f.batch), /task_budget/);
	const pending = { ...e, receipt: null };
	const result = totals([...a, pending], f.budget, f.batch);
	assert.equal(result.estimated, null);
	assert.equal(result.held, e.reserved);
	assert.throws(() => reserveAttempt([...a, pending], f.budget, f.batch, "x", "explain", "x", 0, e.at), /blocked/);
	const receipt = e.receipt;
	assert(receipt);
	for (const patch of [{ ms: 300000 }, { input: 1025 }, { output: 2049 }])
		assert.throws(() => totals([...a, { ...e, receipt: { ...receipt, ...patch } }], f.budget, f.batch));
});
test("missing, duplicate, foreign and incomplete cells are rejected", () => {
	const bad = structuredClone(rows);
	bad[1].cells.pop();
	assert.throws(() => checkStatic(f, bad), /cell_count/);
	bad[1].cells.push(bad[1].cells[0]);
	assert.throws(() => checkStatic(f, bad), /missing_or_duplicate/);
	const other = structuredClone(runs);
	other[0].cells[1].log = "mismatch";
	assert.throws(() => checkPublic(f, rows, other), /wrong_binding/);
	assert.throws(() => checkPublic(f, rows, runs.slice(1)), /public_count/);
	const wrong = structuredClone(rows);
	wrong[0].attempts.pop();
	assert.throws(() => checkStatic(f, wrong));
	assert.throws(() => query(rows[0].pool, "unknown", f.tasks[0].source), /lookup_refused/);
	assert.throws(() => query(rows[0].pool, rows[0].lookups[0].id, f.tasks[1].source), /lookup_refused/);
	assert.equal(runs[7].cells[1].status, "not_run");
});
test("zero independent denominator and partial locations do not establish gains", () => {
	const sample = f.tasks[0];
	const report = evaluate(
		[sample],
		[...rows[0].cells, ...runs[0].cells],
		[
			{
				caseId: sample.caseId,
				independent: false,
				complete: [],
				outcome: "regression",
				sites: [],
				review: "pending",
				evidence: [],
			},
		],
		[rows[0].first],
		[1],
	);
	assert.equal(report.execution.recall.value, null);
	assert.equal(report.execution.met, null);
	assert(report.pairs.every((r) => r.common.microCnyPerNetHit === null));
	assert(report.groups.every((r) => r.impact.sharedOnly === 1));
});
test("release selection preserves missing target and pagination uncertainty", () => {
	const c = { upstream: "test/demo", package: "demo", from: "1.0.0", to: "2.0.0", cutoff: "2026-01-01" };
	const raw = JSON.stringify(
		["v1.0.0", "demo@1.5.0", "v2.0.0", "v3.0.0"].map((tag_name, id) => ({
			id,
			tag_name,
			published_at: id === 2 ? "2026-01-02" : "2025-01-01",
			html_url: `https://github.com/test/demo/releases/tag/${tag_name}`,
			body: null,
			draft: false,
			prerelease: false,
		})),
	);
	const page = {
		url: "https://api.github.com/repos/test/demo/releases?per_page=100&page=1",
		raw,
		sha256: digest(raw),
		at: c.cutoff,
	};
	const result = windowFor(c, [page], null);
	assert.equal(result.target, "missing");
	assert.deepEqual(
		result.releases.map((r) => r.version),
		["1.5.0"],
	);
	assert.equal(windowFor(c, [], "http_422").target, "unknown");
	assert.throws(() => windowFor(c, [{ ...page, raw: "[]" }], null), /page_drift/);
});
test("query, hold, wait, settle and repeated reopen submit once", async () => {
	assert.partialDeepStrictEqual(await recovery(), { sends: 1, settled: 1, replayed: true });
});
test("offline synthetic archive replays all 144 cells from its external pin", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "w4-archive-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const result = run(dir, "write");
	assert.equal(result.static + result.public + result.rules, 144);
	assert.deepEqual(run(dir, "read", result.manifest), result);
	assert.throws(() => run(dir, "read", digest("bad")), /external_pin/);
});
