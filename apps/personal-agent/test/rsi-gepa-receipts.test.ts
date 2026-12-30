// Recovery can discard an unacknowledged tail, never the settled prefix or a sealed prediction.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { probe } from "../scripts/rsi/gepa-funsearch/measure.ts";
import { lock, reader, type Session, writer } from "../scripts/rsi/gepa-funsearch/receipts.ts";
import type { Observation } from "../scripts/rsi/policy.ts";

const row: Observation = { applicable: ["commonJsCalls"], risk: false, sites: [] };
const session: Session = {
	arm: 0,
	start: 0,
	count: 2,
	isolation: probe,
	peakKiB: 90,
	cpuUs: 120,
	wallMs: 10,
	samples: 1,
	runtimeBytes: 5,
	workerBytes: 10,
	peak: { hostKiB: 25, linuxKiB: 100, totalKiB: 125 },
};

function folder(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "rsi-receipts-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("restart resumes at the first missing case and preserves committed bytes", (t) => {
	t.mock.timers.enable({ apis: ["Date"] });
	const dir = folder(t);
	const file = join(dir, "predictions.gz");
	const first = writer(dir, "plan");
	first.append(row);
	first.close();
	const prefix = readFileSync(file);
	appendFileSync(file, "torn write");
	t.mock.timers.tick(90);
	assert.throws(() => writer(dir, "other"), /manifest_drift/);
	const second = writer(dir, "plan");
	try {
		assert.deepEqual(readFileSync(file), prefix);
		assert.equal(second.state.lengths.length, 1);
		assert.throws(() => second.seal(1, 2, 100), /missing_receipts/);
		second.append({ ...row, risk: true }, { ...session, start: 1, count: 1 });
		t.mock.timers.tick(session.wallMs);
		const pin = second.seal(1, 2, 100);
		assert.throws(() => reader(dir, pin, "plan", 1, 2, 99), /budget_exceeded/);
		assert.throws(() => writer(dir, "plan"), /already_sealed/);
		assert.throws(() => reader(dir, "wrong", "plan", 1, 2, 100), /seal_drift/);
		assert.deepEqual(readdirSync(dir).sort(), ["predictions.gz", "seal.json"]);
		const log = reader(dir, pin, "plan", 1, 2, 100);
		try {
			assert(log.resumed);
			assert.equal(log.resumedWallMs, 100);
			assert.deepEqual(log.read(0, 1), { ...row, risk: true });
			assert.deepEqual(log.read(0, 0), row);
			assert.throws(() => log.read(0, 2), /unplanned_read/);
		} finally {
			log.close();
		}
		appendFileSync(file, "extra");
		assert.throws(() => reader(dir, pin, "plan", 1, 2, 100), /extra_predictions/);
	} finally {
		second.close();
	}
});

test("corruption of an acknowledged row prevents recovery", (t) => {
	const dir = folder(t);
	const file = join(dir, "predictions.gz");
	const log = writer(dir, "plan");
	log.append(row);
	log.close();
	const bytes = readFileSync(file);
	bytes[0] ^= 1;
	writeFileSync(file, bytes);
	assert.throws(() => writer(dir, "plan"), /prediction_drift/);
	writeFileSync(file, bytes.subarray(1));
	assert.throws(() => writer(dir, "plan"), /incomplete_predictions/);
});

test("an interrupted first case excludes the batch from resource comparisons", (t) => {
	t.mock.timers.enable({ apis: ["Date"] });
	const dir = folder(t);
	writer(dir, "plan").close();
	t.mock.timers.tick(25);
	const resumed = writer(dir, "plan");
	try {
		resumed.append(row);
		resumed.append(row, session);
		t.mock.timers.tick(session.wallMs);
		const pin = resumed.seal(1, 2, 100);
		const log = reader(dir, pin, "plan", 1, 2, 100);
		try {
			assert.equal(log.resumed, true);
			assert.equal(log.resumedWallMs, 35);
		} finally {
			log.close();
		}
	} finally {
		resumed.close();
	}
});

test("an empty replacement process cannot settle the last receipt", (t) => {
	const log = writer(folder(t), "plan");
	try {
		log.append(row);
		log.append(row);
		assert.throws(() => log.seal(1, 2, 100), /unsettled_session/);
	} finally {
		log.close();
	}
});

test("a probe failure, missing arm or exceeded budget cannot be sealed", (t) => {
	for (const [receipt, reason] of [
		[{ ...session, isolation: { ...probe, uid: 0 } }, /missing_probe/],
		[{ ...session, wallMs: 101 }, /budget_exceeded/],
		[{ ...session, arm: 1 }, /session_order/],
		[{ ...session, count: 1 }, /session_count/],
		[{ ...session, start: 2, count: 0 }, /session_count/],
	] as const) {
		const log = writer(folder(t), "plan");
		try {
			log.append(row);
			log.append(row, receipt);
			assert.throws(() => log.seal(1, 2, 100), reason);
		} finally {
			log.close();
		}
	}
});

test("a competing writer cannot replace the live checkpoint", (t) => {
	const dir = folder(t);
	const unlock = lock(dir);
	try {
		assert.throws(() => lock(dir), /active_writer/);
	} finally {
		unlock();
	}
	lock(dir)();
});
