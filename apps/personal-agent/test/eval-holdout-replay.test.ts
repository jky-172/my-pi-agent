// The frozen scores must survive an offline replay, including missing responses and outstanding charges.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { digestFile } from "../scripts/evaluation/final-freeze.ts";
import { replay } from "../scripts/holdout/replay.ts";
import { root } from "../scripts/holdout/screen.ts";

test("the full public ledger binds the frozen C7 version to 200 disjoint releases with no network or retries", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("offline replay attempted to connect"));
	const file = join(root, "wire.jsonl");
	const before = digestFile(file);
	const result = replay();
	assert.equal(network.mock.callCount(), 0);
	assert.equal(before, digestFile(file));
	assert.equal(result.freeze, "f435be789ac530f1d4b7ce3818f4cd787f5834614b39a071874e1ffc88964077");
	assert.equal(result.uniqueOwners, 200);
	assert.equal(result.downstream, "not_evaluated");
	assert.equal(result.primary.inputs, 200);
	assert.equal(result.primary.completed + result.primary.failed + result.primary.notRun, 200);
	const { budget } = result;
	const reservations: { kind: string; id: string; bodySha256: string }[] = readFileSync(file, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((r) => r.kind === "reserved");
	assert.equal(new Set(reservations.map((r) => r.id)).size, reservations.length);
	assert.equal(new Set(reservations.map((r) => r.bodySha256)).size, reservations.length);
	assert.equal(reservations.length, budget.requests);
	assert.equal(budget.requests, 200);
	assert.equal(budget.heldMicroCny, (budget.requests - budget.knownRequests) * 149914);
	assert.equal(budget.budgetUsedMicroCny, 9527215 + budget.estimatedMicroCny + budget.heldMicroCny);
	assert(budget.budgetUsedMicroCny <= 20000000);
	assert.equal(result.primary.unknownReceipts, budget.requests - budget.knownRequests);
	for (const arm of result.primary.arms) assert.equal(arm.tp + arm.fn, result.primary.targets);
	assert.equal(result.missing.length, result.primary.arms[3].fn);
	assert.equal(result.missing.filter((m) => m.reason === "rejected").length, result.primary.c7.lost);
	assert.equal(
		result.byType.reduce((n, r) => n + r.targets, 0),
		result.primary.targets,
	);
	assert.equal(result.bootstrap.iterations, 5000);
	assert.equal(result.bootstrap.deltaF1.estimate, result.primary.deltaF1);
});
