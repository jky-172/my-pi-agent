import assert from "node:assert/strict";
import { test } from "node:test";
import { projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { deliver, evaluate } from "../scripts/npm-p0/week3-explain/delivery.ts";
import { inputs, wire } from "../scripts/npm-p0/week3-explain/inputs.ts";
import { folder, shared } from "../scripts/npm-p0/week3-repair/ledger.ts";
import { parseRank, verifyRank } from "../scripts/npm-p0/week3-repair/ranking.ts";
import { safeRead } from "../src/tools/project.ts";

const cases = staticBatch("verify");
const [js, , , , node] = cases;
test("reconstructs the previous static wire bytes for Flash and changes only model for GLM", async () => {
	for (const item of cases) {
		const { request, flashHash } = inputs(item);
		const pair = await wire(request, flashHash);
		assert.notEqual(pair.flash.bodyHash, pair.glm.bodyHash);
		assert(!Object.hasOwn(JSON.parse(request.prompt), "logs"));
	}
});
test("hides contradictory prose without changing a verified diagnostic or claiming a corrected answer", () => {
	const p = shared(js);
	const logs = receipts(js.task).map((r) => projectLog(js.task, r));
	const choice = parseRank(js, "explain", JSON.parse(safeRead(folder, "js-wacz-explain.json")).receipt.text);
	const d = deliver(js, p, choice, logs);
	assert.equal(d.accepted, true);
	assert.equal(d.check.status, "conflict");
	assert.equal(d.display.explanation, null);
	assert.equal(d.display.decision, "regression");
	assert.deepEqual(d.verified, verifyRank(js, p, choice, logs));
	const clean = { ...choice, explanation: "原锁加载通过，目标锁加载失败，第9行有发布包风险证据。" };
	assert.equal(deliver(js, p, clean, logs).display.explanation, clean.explanation);
});
test("a rejected structure cannot be rescued by changing prose; unattempted is distinct", () => {
	const p = shared(node);
	const choice = parseRank(node, "rerank", JSON.parse(safeRead(folder, "setup-node-control.json")).receipt.text);
	const d = deliver(node, p, { ...choice, explanation: "没有充分证据。" });
	assert.equal(d.accepted, false);
	assert.equal(d.display.explanation, null);
	assert.equal(d.display.decision, "unknown");
	assert.equal(evaluate(node, p, null).row.status, "not_run");
});
