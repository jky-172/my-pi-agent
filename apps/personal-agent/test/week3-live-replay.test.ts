// Check frozen totals, propagated failures, input isolation, protocol mismatches and non-overlapping charges.
import assert from "node:assert/strict";
import { test } from "node:test";
import { audit } from "../scripts/npm-p0/week3-live/audit.ts";
import { replay } from "../scripts/npm-p0/week3-live/replay.ts";

test("a read-only replay keeps the primary and diagnostic arms separate", async (t) => {
	const connected = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const out = await replay();
	assert.equal(connected.mock.callCount(), 0);
	assert.equal(out.baseline.cells, 30);
	assert.equal(
		out.results.groups.filter((g) => g.group !== "R").reduce((n, g) => n + g.completed, 0),
		21,
	);
	assert.equal(out.records.length, 6);
	assert.equal(out.bill.total.requests, 21);
	assert.equal(out.bill.total.confirmed, 21);
	assert.equal(out.bill.total.estimateMicroCny, 85846);
	assert.equal(out.bill.primary.estimateMicroCny, 67012);
	assert.equal(out.pairs.cost.total.model.microCny, out.bill.primary.estimateMicroCny);
	assert(out.bill.costs.every((r) => r.requests <= 4 && r.ms <= 300000 && r.tools <= 8));
	assert.deepEqual(
		out.bill.stages.map((v) => v.requests),
		[5, 6, 1, 4],
	);
	assert.equal(out.findings.js.site.line, 9);
	assert.equal(out.findings.js.accepted, "unknown");
	assert.equal(out.records[0].C.status, "failed");
	assert.equal(out.records[0].E.status, "not_run");
	assert.equal(out.findings.node, "upstream_denied");
	assert.equal(out.records[4].supplemental.check?.decision, "passed");
	assert.equal(out.records[4].E.status, "not_run");
	const cb = out.pairs.pairs.find((r) => r.pair === "C/B");
	assert.equal(cb?.common.losses, 2);
	assert.equal(cb?.common.gainedLines, 1);
	assert.equal(cb?.common.microCnyPerNetHit, null);
	assert.equal(out.pairs.pool.added, 0);
	assert.equal(out.pairs.tools.lookups, 3);
	assert.equal(out.records[3].raw.final?.decision, "risk");
	assert.equal(out.records[3].C.decision, "unknown");
	assert(out.results.groups.every((g) => g.impact.coverage.value === null));
	await assert.rejects(audit("verify", "rehashed"), /changed_live_archive/);
});
