// Match the independently observed requests to the frozen campaign, including unsuccessful predictions.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { archive } from "../scripts/evaluation/inputs.ts";
import { reconcile, scoreCampaign } from "../scripts/evaluation/score.ts";

test("the published campaign recomputes without network access, including the two original truncations", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => {
		throw new Error("network forbidden");
	});
	const result = await scoreCampaign();
	assert.equal(fetch.mock.callCount(), 0);
	assert.deepEqual(
		result.billing.batches.map((b) => b.requests),
		[37, 10, 20, 7],
	);
	assert.equal(result.billing.knownRequests, 73);
	assert.equal(result.billing.knownTokens, 91422);
	assert.deepEqual(result.extraction.diagnostic.coverage[1], {
		name: "public",
		planned: 4,
		sent: 2,
		parsed: 1,
		targetsWithOutput: 3,
		plannedTargets: 15,
	});
	assert.deepEqual(result.billing.batches[3].unknownUsage, ["rest-hooks"]);
	assert.deepEqual(result.billing.batches[3].notSent, ["clipboardy", "octokit"]);
	assert.deepEqual(
		result.extraction.diagnostic.comparisons.slice(-3).map((r) => r.transport),
		["interrupted", "not_run", "not_run"],
	);
	assert.equal(result.billing.billedCny, null);
	assert.equal(result.recovery.week7.passed, 61);
	assert.equal(result.recovery.week8.recovery, 45);
	assert.equal(result.recovery.A.repeated, 52);
	assert.equal(result.recovery.B.repeated, 0);
	assert.equal(result.paths.hostAgrees, 10);
	assert.equal(result.extraction.groups[1].arms[1].status, "failed");
	assert.equal(result.extraction.groups[2].arms[1].valid, 3);
	assert.equal(result.extraction.holdout.status, "not_run");
	assert.equal(result.agent.groups.M1.strict, 1);
	assert.equal(result.bfcl.archivedAst, result.bfcl.multiple.exact);
});
test("a missing reservation or disagreement between provider and application usage prevents reporting", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pa-reconcile-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "ledger/extraction"), { recursive: true });
	mkdirSync(join(root, "extraction"));
	for (const file of [
		"ledger/extraction/reservation.json",
		"ledger/extraction/wire.jsonl",
		"extraction/attempts.jsonl",
	]) {
		copyFileSync(new URL(file, archive), join(root, file));
	}
	assert.equal(reconcile(root, "extraction").requests, 10);
	const log = join(root, "ledger/extraction/wire.jsonl");
	const rows = readFileSync(log, "utf8").trimEnd().split("\n");
	writeFileSync(log, rows.slice(1).join("\n"));
	assert.throws(() => reconcile(root, "extraction"));
	const first = JSON.parse(rows[1]);
	first.usage.input++;
	first.usage.total++;
	rows[1] = JSON.stringify(first);
	writeFileSync(log, rows.join("\n"));
	assert.throws(() => reconcile(root, "extraction"));
});
