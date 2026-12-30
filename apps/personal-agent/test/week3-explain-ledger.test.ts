import assert from "node:assert/strict";
import { test } from "node:test";
import { cap, pairReserve } from "../scripts/npm-p0/week3-explain/inputs.ts";
import { allowance, type Ledger } from "../scripts/npm-p0/week3-explain/ledger.ts";
import { reserve } from "../scripts/npm-p0/week3-explain/transport.ts";

test("a pair needs room for both worst cases, even when Flash alone would fit", () => {
	const charge: Ledger["charges"][number] = {
		caseId: "other",
		stage: "static",
		model: "glm",
		receipt: {
			bodyHash: "a".repeat(64),
			strippedHash: "b".repeat(64),
			bytes: 100,
			ms: 5000,
			microCny: cap - pairReserve,
			status: "stop",
			httpStatus: 200,
			text: "{}",
			usage: { input: 10, output: 10, total: 20 },
		},
	};
	assert.equal(pairReserve, 1_649_050);
	assert.equal(allowance([charge], "next").open, true);
	charge.receipt.microCny++;
	assert.equal(allowance([charge], "next").open, false);
	charge.receipt.microCny = reserve("glm");
	charge.receipt.usage = null;
	assert.equal(allowance([charge], "next").open, false);
	assert.equal(allowance([charge], "other").timeout, 146500);
	assert.throws(() => allowance([charge, charge, charge], "next"));
});
