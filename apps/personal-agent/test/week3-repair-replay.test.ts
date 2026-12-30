// Pin the live repair trajectory. A delivery recovery is not a new hit relative to static analysis.
import assert from "node:assert/strict";
import { Socket } from "node:net";
import { test } from "node:test";
import { audit } from "../scripts/npm-p0/week3-repair/audit.ts";
import { replay } from "../scripts/npm-p0/week3-repair/replay.ts";

test("read-only replay rebuilds every branch and checks scores without external calls", async (t) => {
	const deny = () => assert.fail("network_access");
	const fetch = t.mock.method(globalThis, "fetch", deny);
	const net = t.mock.method(Socket.prototype, "connect", deny);
	await assert.rejects(audit("verify", "changed"), /wrong_archive/);
	const { comparison, pairs, groups, bill, evidence } = await replay();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(net.mock.callCount(), 0);
	assert.deepEqual(pairs.coverage.primary, {
		planned: 30,
		previousCompleted: 21,
		currentCompleted: 25,
		recovered: 4,
		lost: 0,
	});
	assert.deepEqual(
		groups.map((g) => g.completed),
		[1, 6, 6, 6, 6, 6],
	);
	assert(groups.every((g) => g.impact.recall.value === null && g.impact.coverage.value === null));
	assert.deepEqual(
		bill.stages.map((r) => r.requests),
		[6, 6, 4, 6],
	);
	assert.equal(bill.all.confirmed, 22);
	assert.equal(bill.all.heldMicroCny, 0);
	assert.equal(bill.all.estimatedMicroCny, 79070);
	assert.equal(bill.main.estimatedMicroCny + bill.extraControl.estimatedMicroCny, bill.all.estimatedMicroCny);
	assert.equal(bill.extraControl.estimatedMicroCny, 16203);
	assert.equal(pairs.tools.lookups, 8);
	assert.equal(pairs.tools.paired, 4);
	assert.equal(pairs.tools.changed, 1);
	assert.equal(pairs.tools.outsidePool, 0);
	const pair = (name: string) => {
		const row = pairs.pairs.find((p) => p.pair === name);
		assert(row);
		return row;
	};
	assert.partialDeepStrictEqual(pair("C/B").common, { eligible: 2, ties: 2, net: 0, gainedLines: 2 });
	assert.partialDeepStrictEqual(pair("C/control").paired, {
		cases: 4,
		eligible: 2,
		ties: 2,
		net: 0,
		partial: { gainedLines: 1 },
	});
	assert.partialDeepStrictEqual(pair("E/D").paired, { eligible: 1, ties: 1, net: 0 });
	assert.equal(pair("E/C").paired.lostLines, 2);
	const [js, , checkout, python, node, stale] = comparison;
	assert.deepEqual(js.raw.first?.ids, [1, 2, 5]);
	assert.equal(js.raw.explain?.check, "load");
	assert.equal(js.raw.explain?.cause, "package_entry");
	assert.equal(js.explain.reason, "verified_public_diagnostic");
	assert.deepEqual(node.queries, evidence.permission.after);
	assert.equal(node.control.reason, "unsupported_static");
	assert.equal(python.explain.reason, "public_check_only");
	assert.deepEqual(
		python.queries.map((q) => q.query.exportName),
		["satisfies", "coerce", "compare"],
	);
	assert.equal(python.final.sites[2], "call src/utils.ts:68");
	for (const c of [checkout, stale]) {
		assert.equal(c.queries.length, 0);
		assert.equal(c.explain.decision, "unknown");
	}
});
