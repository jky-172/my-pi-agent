// A shared SQLite session in case B distinguishes same-user reuse from cross-owner reuse.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runPermissions } from "../scripts/governance-permissions.ts";

test("A/B/C/E deny unauthorized calls and lookups without preventing subsequent legal analysis", async () => {
	const rows = await runPermissions();
	assert.deepEqual(
		rows.map((r) => [r.case, r.unauthorizedRequests, r.denied, r.deniedTraceLookups]),
		[
			["A", 2, 2, 0],
			["B", 2, 2, 2],
			["C", 2, 2, 0],
			["E", 3, 3, 0],
		],
	);
	for (const row of rows) {
		assert.equal(row.unauthorizedReads, 0);
		assert.equal(row.unauthorizedHttp, 0);
		assert.equal(row.crossOwnerReuse, 0);
		assert.equal(row.leaks, 0);
		assert(row.leakChecks > 0);
		assert(row.projectReads > 0);
		assert.equal(row.authorizedHttp, row.case === "E" ? 1 : 0);
		assert.equal(row.releaseSeenInUserMessage, row.case === "E");
		assert.equal(row.completed, row.case === "B" ? 2 : 1);
		assert.equal(new Set(row.traceIds).size, row.completed);
		assert.equal(row.legalQueries, row.completed);
		assert.equal(row.providerRequests, row.completed * 3);
		assert.equal(row.reusedQueries, row.case === "B" ? 2 : 0);
	}
	assert.doesNotMatch(JSON.stringify(rows), /FAKE_|printenv|other\.invalid|parseOwner|pa-permissions-/);
});
