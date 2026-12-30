// Exercise the write-once development run and independent scoring without network access or real holdouts.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Evaluate } from "../scripts/rsi/gepa-funsearch/fitness.ts";
import { runGepa, verifyGepa } from "../scripts/rsi/gepa-funsearch/gepa.ts";
import { initial } from "../scripts/rsi/gepa-funsearch/instruction.ts";
import { seed } from "../scripts/rsi/gepa-funsearch/search.ts";
import { evaluate } from "./rsi-gepa-local.ts";

function folder(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "gepa-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

const worker = "0".repeat(64);

test("a two-batch pilot never sends a request, carries only G guidance and verifies a pinned final comparison", async (t) => {
	const dir = folder(t);
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const pin = await runGepa(dir, { worker, evaluate });
	assert.deepEqual(readdirSync(dir).sort(), ["events.jsonl", "manifest.json", "predictions.gz", "seal.json"]);
	const result = verifyGepa(dir, pin);
	assert.equal(result.scope, "synthetic-gepa");
	assert.equal(result.formal, "not_run");
	assert.equal(result.reference, "H");
	assert.equal(result.results.length, 2);
	assert.equal(result.limits.modelRequests, 0);
	assert.equal(result.limits.microCny, 0);
	assert.equal(result.limits.retries, 0);
	assert.equal(network.mock.callCount(), 0);
	for (const { fixed, learned, cleared, reflection, transfer } of result.results) {
		for (const pair of [fixed, learned, cleared, reflection, transfer]) {
			assert.equal(pair.positives, 5);
			assert.equal(pair.wins + pair.losses + pair.bothMiss + pair.bothHit, 5);
			assert.equal(pair.next.errors, 0);
			assert.equal(pair.next.format, 1);
		}
	}
	const [first, second] = result.results;
	assert.equal(first.transfer.net, 0);
	assert.equal(first.transferEligible, false);
	assert.equal(second.transferEligible, true);
	assert.equal(first.learned.net, 0.4);
	assert.equal(first.reflection.net, 0.4);
	assert(first.gained);
	assert.deepEqual(first.learned, first.cleared);
	assert.equal(second.transfer.net, 0.4);
	assert.equal(second.transfer.strictLost, 0);
	assert(second.transfer.improved);
	assert(second.gained);
	assert.equal(result.decision, "pilot_complete");
	const log = readFileSync(join(dir, "events.jsonl"), "utf8");
	assert.doesNotMatch(log, /@synthetic|require\(|SILICONFLOW|snapshot|\.cjs/);
	const events = log
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.equal(events.filter((e) => e.kind === "reserve").length, 36);
	assert.equal(events.filter((e) => e.kind === "reflect").length, 12);
	const previous = events.filter((e) => e.kind === "retain" && e.batch === 1 && e.arm === "G").at(-1);
	const starts = events.filter((e) => e.kind === "start" && e.batch === 2);
	assert.deepEqual(starts.find((e) => e.arm === "G").instruction, previous.guides[0]);
	for (const event of starts.filter((e) => e.arm !== "G")) assert.deepEqual(event.instruction, initial);
	assert.deepEqual(verifyGepa(dir, pin), result);
	await assert.rejects(runGepa(dir, { worker, evaluate }), /already_started/);
	assert.throws(() => verifyGepa(dir, worker), /seal_drift/);
	for (const [name, reason] of [
		["predictions.gz", /prediction_drift/],
		["events.jsonl", /journal_drift/],
		["manifest.json", /manifest_drift/],
		["seal.json", /seal_drift/],
	] as const) {
		appendFileSync(join(dir, name), "x");
		assert.throws(() => verifyGepa(dir, pin), reason);
	}
});

test("two consecutive batches without a gain over H and F stop expansion", async (t) => {
	const dir = folder(t);
	const unchanged: Evaluate = (_, inputs, ms, accept) => evaluate(seed, inputs, ms, accept);
	const pin = await runGepa(dir, { worker, evaluate: unchanged });
	const result = verifyGepa(dir, pin);
	assert.equal(result.decision, "stop_no_gain");
	assert.equal(result.reference, "H");
	for (const row of result.results) {
		assert(!row.gained);
		assert.equal(row.learned.net, 0);
		assert.equal(row.reflection.net, 0);
	}
});

test("worker failure preserves the consumed registration and never publishes a partial winner", async (t) => {
	const dir = folder(t);
	const fail: Evaluate = async () => {
		throw new Error("prediction_failed");
	};
	await assert.rejects(runGepa(dir, { worker, evaluate: fail }), /prediction_failed/);
	assert.deepEqual(readdirSync(dir).sort(), ["events.jsonl", "manifest.json"]);
	await assert.rejects(runGepa(dir, { worker, evaluate }), /already_started/);
});

test("a truncated journal blocks publication even if all subsequent predictions succeed", async (t) => {
	const dir = folder(t);
	let first = true;
	const truncate: Evaluate = (...args) => {
		if (first) {
			first = false;
			truncateSync(join(dir, "events.jsonl"));
		}
		return evaluate(...args);
	};
	await assert.rejects(runGepa(dir, { worker, evaluate: truncate }), /journal_drift/);
	assert(!existsSync(join(dir, "seal.json")));
	assert(!existsSync(join(dir, "predictions.gz")));
});
