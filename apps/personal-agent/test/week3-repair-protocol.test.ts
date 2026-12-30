// Probe every permitted call ID without reading a previous rank or sending a single model request.
import assert from "node:assert/strict";
import { test } from "node:test";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { anchor } from "../scripts/npm-p0/week3-repair/controls.ts";
import { checkPlan, plan, shared, turn } from "../scripts/npm-p0/week3-repair/ledger.ts";
import { queryCalls } from "../scripts/npm-p0/week3-repair/lookup.ts";
import { rankRequest } from "../scripts/npm-p0/week3-repair/ranking.ts";
import { assertContrast } from "../scripts/npm-p0/week3-repair/trial.ts";

const cases = staticBatch("verify");
test("each selector changes only the bound lookup results, with no model, verdict or logs", (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected_network"));
	const counts = cases.map((c) => {
		const p = shared(c);
		const control = rankRequest(c, p, "rerank", []);
		const data = JSON.parse(control.prompt);
		assert.deepEqual(data.lookups, []);
		assert(!Object.hasOwn(data, "logs") && !Object.hasOwn(data, "check"));
		const all = c.details.ranked;
		const calls = all.flatMap((s, i) => (s.kind === "call" ? [i + 1] : []));
		for (const id of calls) {
			const queries = queryCalls(c, [id]);
			const treated = rankRequest(c, p, "rerank", queries);
			assertContrast(control, treated, queries);
			const [match] = JSON.parse(treated.prompt).lookups;
			assert(match.ids.includes(id));
			assert.deepEqual(match.query, queries[0].query);
			assert.deepEqual(
				match.ids.map((n: number) => all[n - 1].id),
				queries[0].ids,
			);
			assert.throws(
				() =>
					assertContrast(
						control,
						{ ...treated, prompt: JSON.stringify({ ...JSON.parse(treated.prompt), previousRank: [1] }) },
						queries,
					),
				/unmatched_rerank/,
			);
		}
		return calls.length;
	});
	assert.deepEqual(counts, [2, 7, 0, 31, 1, 0]);
	assert.equal(fetch.mock.callCount(), 0);
});
test("fixed upstream proposal, unchanged scoring code, exact budget and no unmatched paid slot", async () => {
	checkPlan(cases, anchor);
	const frozen = plan(cases);
	assert.deepEqual(
		frozen.scope.map((r) => r.slots.length),
		[4, 4, 3, 4, 4, 3],
	);
	assert.equal(frozen.scope.filter((r) => r.proposal !== null).length, 5);
	const { requestsTotal, reserveMicroCny, authorizedMicroCny } = frozen.budget;
	assert.equal(requestsTotal * reserveMicroCny, 3298108);
	assert.equal(authorizedMicroCny, 3300000);
	assert.throws(() => checkPlan(cases, "changed"), /wrong_grant/);
	const checkout = cases[2],
		control = rankRequest(checkout, shared(checkout), "rerank", []);
	await assert.rejects(turn(checkout, "lookup", control, [], "replay", anchor), /slot_denied/);
});
