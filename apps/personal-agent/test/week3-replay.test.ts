// Exercise the sealed six-case plan and fail closed even when a modified row has a fresh digest.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rebuild, verifyPlan } from "../scripts/npm-p0/week3/batch.ts";
import { digest, dir } from "../scripts/npm-p0/week3/cases.ts";
import type { RecordRow } from "../scripts/npm-p0/week3/protocol.ts";
import { rootDigest } from "../scripts/npm-p0/week3/replay.ts";
import { scanClient } from "../src/analysis/call-index.ts";
import { safeRead } from "../src/tools/project.ts";

test("a read-only replay checks all 30 cells, abstentions and partial denominators", (t) => {
	const connected = t.mock.method(globalThis, "fetch", () => assert.fail("offline"));
	const out = rebuild("verify", rootDigest);
	assert.equal(out.cells, 30);
	assert.equal(out.summary.length, 6);
	const b = out.metrics.find((v) => v.group === "B");
	assert(b);
	assert.equal(b.impact.coverage.value, null);
	assert.equal(b.impact.sharedOnly, 4);
	const calls = b.top3.find((v) => v.kind === "call");
	assert.deepEqual(calls?.rate, { numerator: 2, denominator: 2, value: 1 });
	assert.equal(calls?.partial.cases, 2);
	const cb = out.pairs.find((v) => v.pair === "C/B");
	assert.equal(cb?.common.cases, 0);
	assert.equal(cb?.planned.losses, 2);
	assert.equal(cb?.common.microCnyPerNetHit, null);
	assert.equal(connected.mock.callCount(), 0);
	assert.throws(() => rebuild("verify", digest("new root")), /changed_archive/);
});
test("reject omitted, transposed, mischarged and rehashed predictions", () => {
	const rows: RecordRow[] = safeRead(dir, "predictions.jsonl")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.throws(() => verifyPlan(rows.slice(1), rows), /plan_size/);
	assert.throws(() => verifyPlan([rows[1], rows[0], ...rows.slice(2)], rows), /wrong_cell/);
	const altered = (row: RecordRow) => verifyPlan([row, ...rows.slice(1)], rows);
	assert.throws(() => altered({ ...rows[0], phase: "public" }), /phase_error/);
	assert.throws(() => altered({ ...rows[0], microCny: 1 }), /charge_mismatch/);
	assert.throws(() => altered({ ...rows[0], usage: { ...rows[0].usage, tools: 9 } }), /task_budget/);
	const wrong: RecordRow = { ...rows[0], status: "completed", decision: "risk" };
	assert.throws(() => altered({ ...wrong, inputDigest: digest(wrong) }), /changed_prediction/);
});
test("a pair of aliases from distinct subpaths remains separate in the real binding index", () => {
	const result = scanClient("pkg", {
		snapshot: digest("synthetic"),
		manifest: '{"dependencies":{"pkg":"1.0.0"}}',
		gaps: [],
		files: [
			{
				file: "use.ts",
				source: "import {f as left} from 'pkg/one';\nimport {f as right} from 'pkg/two';\nleft();\nright();",
			},
		],
	});
	assert.deepEqual(
		result.locations.filter((l) => l.kind === "call").map((l) => [l.entry, l.exportName, l.line]),
		[
			["pkg/one", "f", 3],
			["pkg/two", "f", 4],
		],
	);
});
