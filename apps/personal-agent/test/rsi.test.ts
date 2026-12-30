import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { digest } from "../scripts/npm-p0/week3-closeout/seal.ts";
import { encode, put, seal, verify } from "../scripts/rsi/archive.ts";
import { register } from "../scripts/rsi/fixtures.ts";
import { type Cell, judge } from "../scripts/rsi/judge.ts";
import { actions, type History, learn, order, p0 } from "../scripts/rsi/policy.ts";
import { cost, trial } from "../scripts/rsi/trial.ts";

test("requires three distinct groups per competing action and preserves the fixed order on a tie", () => {
	const rows: History[] = actions.flatMap((action) =>
		[1, 2, 3].map((group) => ({
			group: String(group),
			signal: "require_gap",
			applicable: [...actions],
			action,
			outcome: action === "commonJsCalls" ? "accepted" : "tie",
			improved: 0,
			degraded: 0,
			wallMs: 1,
		})),
	);
	const models = [learn(rows), learn(rows.slice(1)), learn(rows.map((row) => ({ ...row, outcome: "tie" })))];
	assert.deepEqual(order([...actions], "require_gap", models[0]), ["commonJsCalls", "releaseOrder", "formatRisk"]);
	assert.deepEqual(order([...actions], "require_gap", models[1]), actions);
	assert.deepEqual(order([...actions], "require_gap", models[2]), actions);
	assert.deepEqual(order(["commonJsCalls"], "require_gap", models[0]), ["commonJsCalls"]);
	assert.throws(() => learn([...rows, rows[0]]), /duplicate_history/);
	const single = learn(rows.map((row) => ({ ...row, applicable: [row.action] })));
	assert(single.counts.every((row) => row.n === 0));
	const failed = learn(rows.map((row) => (row.group === "1" ? { ...row, outcome: "incomplete" } : row)));
	assert.deepEqual(order([...actions], "require_gap", failed), actions);
});

test("the fixture roster has no client copies disguised by different package names", () => {
	const { groups } = register();
	const seen = new Set<string>();
	for (const group of groups) {
		for (const { client, name } of [...group.development, ...group.heldOut]) {
			const hash = createHash("sha256");
			for (const { file, source } of client.files)
				hash.update(file).update("\0").update(source.replaceAll(name, "pkg"));
			const fingerprint = hash.digest("hex");
			assert(!seen.has(fingerprint), group.id);
			seen.add(fingerprint);
			assert.match(name, /^pkg-[0-9a-f]+$/);
		}
	}
});

test("an abandoned reservation consumes the remainder and cannot relaunch on resume", () => {
	const dir = mkdtempSync(join(tmpdir(), "rsi-reserve-"));
	const inputs = register().groups[0].development;
	const key = "cancelled";
	const planPin = digest("fixture");
	try {
		put(dir, "reserve-cancelled.json", digest(encode({ planPin, key, policy: p0, inputs })));
		const first = trial(dir, "never-run", planPin);
		const result = first.run(key, inputs, p0, 42);
		assert.deepEqual(result, { kind: "failed", reason: "interrupted", wallMs: 42 });
		assert.equal(cost(first.cells).wallExact, false);
		assert.equal(cost(first.cells).cpuUs, null);
		assert.throws(() => first.run(key, inputs, p0, 42), /duplicate_cell/);
		assert.deepEqual(trial(dir, undefined, planPin).run(key, inputs, p0, 42), result);
		assert.throws(() => trial(dir, undefined, planPin).run(key, [], p0, 42), /cell_spec_drift/);
		assert.throws(() => trial(dir, undefined, planPin).run("missing", inputs, p0), /missing_sealed_cell/);
	} finally {
		unlinkSync(join(dir, "reserve-cancelled.json"));
		unlinkSync(join(dir, "cell-cancelled.json"));
		rmdirSync(dir);
	}
});

test("format recall needs a control, never trades a false warning for a hit and reports unknown precision", () => {
	const { groups, labels } = register();
	const inputs = groups.find((group) => group.primary === "formatRecall")?.development;
	assert(inputs);
	const base: Cell = {
		kind: "complete",
		cpuUs: 1,
		wallMs: 1,
		peakKiB: 1,
		rows: inputs.map(() => ({ risk: false, applicable: ["formatRisk"], sites: [] })),
	};
	const correct: Cell = {
		...base,
		rows: base.rows.map((row, i) => ({ ...row, risk: labels[inputs[i].client.snapshot].risk })),
	};
	const result = judge("formatRecall", inputs, labels, base, correct);
	assert(result.outcome === "accepted");
	assert.equal(result.metrics.base.format.precision.value, null);
	assert.equal(result.metrics.next.format.recall.value, 1);
	const single = inputs.findIndex((input) => labels[input.client.snapshot].risk);
	const unsupported = judge(
		"formatRecall",
		[inputs[single]],
		labels,
		{ ...base, rows: [base.rows[single]] },
		{ ...correct, rows: [correct.rows[single]] },
	);
	assert(unsupported.outcome === "rejected");
	assert.deepEqual(unsupported.reasons, ["missing_positive_or_control"]);
	const over = judge("formatRecall", inputs, labels, base, {
		...base,
		rows: base.rows.map((row) => ({ ...row, risk: true })),
	});
	assert(over.outcome === "rejected");
	assert.deepEqual(over.reasons, ["new_false_positive"]);
	const lost = judge("formatRecall", inputs, labels, correct, base);
	assert(lost.outcome === "rejected");
	assert.deepEqual(lost.reasons, ["lost_true_positive"]);
	const failed = judge("formatRecall", inputs, labels, base, { kind: "failed", reason: "timeout", wallMs: 12 });
	assert.equal(failed.outcome, "incomplete");
});

test("rejects improved Top-3 when the candidate adds a wrong binding", () => {
	const { groups, labels } = register();
	const inputs = groups[0].development;
	const [call] = labels[inputs[0].client.snapshot].calls;
	const base: Cell = {
		kind: "complete",
		cpuUs: 1,
		wallMs: 1,
		peakKiB: 1,
		rows: inputs.map(() => ({ sites: [], risk: false, applicable: ["commonJsCalls"] })),
	};
	const safe: Cell = { ...base, rows: [{ ...base.rows[0], sites: [call] }, base.rows[1]] };
	assert.equal(judge("callTop3", inputs, labels, base, safe).outcome, "accepted");
	const rejected = judge("callTop3", inputs, labels, base, {
		...safe,
		rows: [safe.rows[0], { ...safe.rows[1], sites: [{ ...call, line: 1 }] }],
	});
	assert.equal(rejected.outcome, "rejected");
	assert.equal(rejected.improved, 1);
	assert.deepEqual(rejected.reasons, ["new_false_positive"]);
});

test("rejects prediction drift and detects a missing archive cell", () => {
	const dir = mkdtempSync(join(tmpdir(), "rsi-integrity-"));
	try {
		put(dir, "cell-test.json", { rows: [] });
		const pin = seal(dir);
		verify(dir, pin);
		writeFileSync(join(dir, "cell-test.json"), "{}");
		assert.throws(() => verify(dir, pin), /archive_drift/);
		unlinkSync(join(dir, "cell-test.json"));
		assert.throws(() => verify(dir, pin), /missing_or_unregistered_archive_file/);
	} finally {
		unlinkSync(join(dir, "seal.json"));
		rmdirSync(dir);
	}
});
