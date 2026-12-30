// Isolate journal checks from the archive checksum gate so each accounting invariant is exercised directly.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reconcileContinuation } from "../scripts/evaluation/glm-ledger.ts";

test("GLM continuation rejects altered settlement, replayed inputs, missing reservations and mismatched usage", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => {
		throw new Error("Network forbidden");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-glm-audit-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	cpSync(new URL("../experiments/glm-53/", import.meta.url), root, { recursive: true });
	const original = await reconcileContinuation(root);
	assert.equal(
		original.budgetUsedMicroCny,
		1_500_000 + original.continuation.estimatedMicroCny + original.continuation.heldMicroCny,
	);
	assert.equal(original.accountedMicroCny, 1_430_000 + original.continuation.estimatedMicroCny);

	async function rejects(file: string, edit: (text: string) => string) {
		const path = join(root, "continuation", file);
		const bytes = readFileSync(path);
		writeFileSync(path, edit(bytes.toString("utf8")));
		await assert.rejects(reconcileContinuation(root), assert.AssertionError);
		writeFileSync(path, bytes);
	}
	await rejects("ledger/bfcl/reservation.json", (text) =>
		JSON.stringify({ ...JSON.parse(text), userReportedMicroCny: 0 }),
	);
	await rejects("bfcl/observations.jsonl", (text) => {
		const rows = text.trimEnd().split("\n");
		rows[13] = rows[0];
		return rows.join("\n");
	});
	await rejects("ledger/bfcl/wire.jsonl", (text) => text.slice(text.indexOf("\n") + 1));
	await rejects("ledger/bfcl/wire.jsonl", (text) => {
		const rows = text.trimEnd().split("\n");
		const receipt = JSON.parse(rows[1]);
		receipt.usage.input++;
		receipt.usage.total++;
		rows[1] = JSON.stringify(receipt);
		return rows.join("\n");
	});
	assert.equal(network.mock.callCount(), 0);
});
