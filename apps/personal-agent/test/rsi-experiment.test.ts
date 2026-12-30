// Run the complete synthetic protocol from an empty directory and replay only sealed receipts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { read } from "../scripts/rsi/archive.ts";
import { audit } from "../scripts/rsi/audit.ts";
import { replay } from "../scripts/rsi/main.ts";
import { actions, budget } from "../scripts/rsi/policy.ts";

test("equal-budget search, locked holdout and offline audit round trip", () => {
	const dir = mkdtempSync(join(tmpdir(), "rsi-roundtrip-"));
	try {
		const main = join(import.meta.dirname, "../scripts/rsi/main.ts");
		const output = execFileSync(process.execPath, ["--conditions=source", main, "run", dir], {
			encoding: "utf8",
			windowsHide: true,
		});
		const { pin, summary }: { pin: string; summary: unknown } = JSON.parse(output);
		const report = replay(dir, pin);
		assert.deepEqual(report.summary, summary);
		assert.equal(report.m1Locked, true);
		assert.equal(report.learningCost.workerInvocations, 12);
		assert.equal(report.history[0].unsafeDemo?.outcome, "rejected");
		const record = read<ReturnType<typeof audit> & { total: typeof report.learningCost }>(dir, "audit.json");
		const { total, ...review } = record;
		assert.deepEqual(review, audit(report));
		assert.equal(total.workerInvocations, 108);
		assert.equal(
			total.modelRequests + total.externalRuns + total.microCny + total.inputTokens + total.outputTokens,
			0,
		);
		assert.equal(review.status, "negative_transfer");
		assert.equal(review.retained, "M0");
		assert.equal(review.livePromotion, false);
		assert.deepEqual(report.summary[0], {
			cohort: "all",
			planned: 6,
			M0: 4,
			M1: 3,
			m1Only: 1,
			m0Only: 2,
			both: 2,
			neither: 1,
		});
		for (const { M0, M1 } of report.pairs) {
			assert(M1);
			assert.deepEqual(M0.dev.order, actions);
			assert.deepEqual(M1.dev.order, review.learnedOrder);
			for (const { dev, heldOut } of [M0, M1]) {
				assert.equal(dev.attempts.length, budget.candidates);
				assert.equal(dev.attempts[0].parent, "P0");
				assert.equal(dev.incomplete, false);
				assert.notEqual(heldOut.outcome, "incomplete");
				assert(dev.cost.wallMs <= budget.wallMs);
			}
		}
		const mixed = report.pairs.find((row) => row.group === "a-mixed");
		assert.deepEqual(
			mixed?.M1?.dev.attempts.map((row) => [row.parent, row.result.outcome]),
			[
				["P0", "accepted"],
				["commonJsCalls", "accepted"],
			],
		);
		const miss = report.pairs.find((row) => row.group === "s-miss");
		assert(miss?.M0.dev.first && miss.M1?.dev.first);
		assert(!miss.M0.success && !miss.M1.success);
		const target = join(dir, "cell-h-alias-history-P0.json");
		appendFileSync(target, " ");
		assert.throws(() => replay(dir, pin), /archive_drift/);
		unlinkSync(target);
		assert.throws(() => replay(dir, pin), /missing_or_unregistered_archive_file/);
	} finally {
		for (const name of readdirSync(dir)) unlinkSync(join(dir, name));
		rmdirSync(dir);
	}
});
