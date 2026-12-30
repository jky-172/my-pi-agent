// Synthetic decision cases are independent of the real, read-only js-wacz journal.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide, type Trial } from "../scripts/npm-p0/decision.ts";
import { replay } from "../scripts/npm-p0/replay.ts";

const before = {
	kind: "checked",
	version: "1.0.0",
	entry: "a",
	load: "pass",
	call: true,
	testsPassed: 1,
	testExit: 0,
	probe: true,
} satisfies Trial;
const after = { ...before, version: "2.0.0", entry: "b" };
const failure = {
	kind: "failed",
	version: after.version,
	entry: "b",
	load: "failed",
	diagnostic: { location: "lib.js:3", message: "missing export" },
	testsPassed: 0,
	probe: false,
} satisfies Trial;
function evaluate(upgrade: Trial[], base: Trial[] = [before, before]) {
	return decide(base, upgrade, before.version, after.version);
}

test("matching target failures in two clean rounds reproduce a loading regression", () => {
	assert.deepEqual(evaluate([failure, failure]), {
		kind: "regression",
		stage: "load",
		diagnostic: failure.diagnostic,
	});
});
test("both sides pass only in the checked scope", () => {
	assert.deepEqual(evaluate([after, after]), { kind: "not_reproduced" });
});
test("a broken baseline blocks attribution", () => {
	assert.deepEqual(evaluate([failure, failure], [before, { ...before, call: false }]), {
		kind: "unverified",
		reason: "baseline_failed",
	});
});
test("two identical failures with the wrong installed version are unverified", () => {
	const stale = { ...failure, version: before.version };
	assert.deepEqual(evaluate([stale, stale]), { kind: "unverified", reason: "version_mismatch" });
});
test("flaky, incomplete and unrelated failures cannot confirm a regression", () => {
	for (const pair of [
		[failure, after],
		[failure],
		[failure, { ...failure, diagnostic: { ...failure.diagnostic, message: "another failure" } }],
		[failure, { ...failure, diagnostic: { ...failure.diagnostic, location: "other.js:2" } }],
		[after, { kind: "unavailable", reason: "unrelated_or_missing_diagnostic" }],
	] satisfies Trial[][]) {
		assert.equal(evaluate(pair).kind, "unverified");
	}
});
test("zero effective tests and probe-only failures never count as a business result", () => {
	for (const trial of [
		{ ...after, testsPassed: 0 },
		{ ...after, probe: false },
		{ ...after, testExit: 1 },
	]) {
		assert.equal(evaluate([trial, trial]).kind, "unverified");
	}
});
test("the real archive replays without a network and keeps the failed installation separate", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network access"));
	const result = replay();
	assert.equal(network.mock.callCount(), 0);
	assert.deepEqual(result.earlier, { kind: "unverified", reason: "install" });
	assert.equal(result.verdict.kind, "regression");
	assert.equal(result.verdict.diagnostic.location, "index.js:9");
	assert.equal(result.changedPackages.length, 20);
	const { A1, A2, B1, B2, C1 } = result.trials;
	assert.deepEqual(A1, A2);
	assert.deepEqual(B1, B2);
	assert.equal(C1.kind, "checked");
	assert.equal(C1.probe, false);
	assert.equal(C1.call, true);
	assert.equal(C1.testsPassed, 1);
});
test("tampered logs, checkpoints, reference and prior attempts are rejected before reporting", (t) => {
	const root = mkdtempSync(join(tmpdir(), "npm-p0-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const file of [
		"logs/B2-load.txt",
		"day1.json",
		"ab.json",
		"reference.json",
		"runs.jsonl",
		"failed-install/logs/A1-install.txt",
	]) {
		const dir = join(root, file.replaceAll("/", "-"));
		cpSync(join(import.meta.dirname, "../experiments/npm-p0/days-1-2"), dir, { recursive: true });
		appendFileSync(join(dir, file), " ");
		assert.throws(() => replay(dir), /checksum/);
	}
});
