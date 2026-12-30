// Rebuild both arms from immutable responses, counting every timeout as a failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareGlm } from "../scripts/evaluation/compare-glm.ts";

test("same-task model comparison includes aborted streams, quote effects and unchanged sealed inputs", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => {
		throw new Error("Network forbidden");
	});
	const { billing, agent, bfcl, extraction } = await compareGlm();
	assert.equal(network.mock.callCount(), 0);
	assert.deepEqual(
		agent.arms.map((r) => [r.arm, r.qwen.strict, r.glm.strict, r.wins, r.ties, r.losses]),
		[
			["M0", 0, 5, 5, 1, 0],
			["M1", 1, 4, 3, 3, 0],
		],
	);
	assert.deepEqual(
		agent.pairs.filter((p) => p.after === "timeout").map((p) => p.id),
		["T4-M1", "T6-M1", "T6-M0"],
	);
	assert.equal(agent.prefetch.acceptance.qualityGate, false);
	assert.deepEqual(
		[agent.prefetch.both.left, agent.prefetch.both.right].map((r) => [r.tasks, r.sent, r.usage.tokens?.total]),
		[
			[4, 16, 26067],
			[4, 8, 17677],
		],
	);
	assert.deepEqual(bfcl.multiple, { n: 10, selected: 10, exact: 9 });
	assert.equal(bfcl.archivedAst, 9);
	assert.deepEqual([bfcl.sent, bfcl.completed, bfcl.irrelevance.strict], [20, 19, 7]);
	assert.deepEqual(
		bfcl.changes.map((r) => r.id),
		["multiple_124", "irrelevance_225", "irrelevance_203"],
	);
	assert.partialDeepStrictEqual(extraction.groups[0].arms, [
		{ arm: "A", tp: 3, fp: 0, fn: 2 },
		{ arm: "B", tp: 2, fp: 2, fn: 3 },
		{ arm: "C", tp: 2, fp: 0, fn: 3 },
	]);
	assert.deepEqual(extraction.holdout, { planned: 4, status: "not_run" });
	assert.deepEqual(extraction.common, {
		ids: ["200", "110", "120", "150", "387316667", "octokit"],
		qwen: { claims: 4, singleCharacter: 4 },
		glm: { claims: 4, singleCharacter: 0 },
	});
	assert.deepEqual(extraction.inputs.find((row) => row.id === "clipboardy")?.effects?.lost, [0]);
	assert.deepEqual(extraction.diagnostic.matched.ids, ["200", "110", "150", "387316667"]);
	assert.deepEqual(
		extraction.diagnostic.matched.cells.map((row) => [row.singleCharacter, row.claims, row.B, row.C]),
		[
			[3, 3, 0, 0],
			[0, 4, 2, 2],
			[0, 4, 2, 2],
			[0, 4, 2, 2],
		],
	);
	assert.equal(billing.base.requests, 53);
	assert.equal(billing.base.knownTokens, 70461);
	assert.equal(billing.userReportedMicroCny, 1430000);
	assert.equal(billing.billedCny, null);
	assert(billing.budgetUsedMicroCny <= 10_000_000);
});
