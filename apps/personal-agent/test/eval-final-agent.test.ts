// Mock the actual Pi HTTP boundary, keeping every final task in the denominator.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayFinalAgent, runFinalAgent } from "../scripts/evaluation/final-agent.ts";
import { verifyFreeze } from "../scripts/evaluation/final-freeze.ts";

test("final run pins the original first input, retains every failure and blocks a duplicate start", async (t) => {
	const block = t.mock.method(globalThis, "fetch", () => assert.fail("no network"));
	const root = mkdtempSync(join(tmpdir(), "pa-final-run-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const dir = join(root, "agent");
	const prior = verifyFreeze();
	assert.equal(prior.previousMicroCny, 8610702);
	assert.equal(prior.capMicroCny, 20000000);
	const sent: string[] = [];
	const requestForRun =
		(id: string): typeof fetch =>
		async (_url, init) => {
			const body = JSON.parse(String(init?.body));
			assert.equal(body.thinking_budget, 1024);
			assert.doesNotMatch(String(init?.body), /FAKE_KEY|expectedOutcome|annotationReason/);
			sent.push(id);
			return Response.json({ error: { message: "synthetic-error" } }, { status: 503 });
		};
	const result = await runFinalAgent(dir, "FAKE_KEY", requestForRun);
	assert.equal(new Set(sent).size, 12);
	assert.equal(sent.length, 12);
	assert.equal(result.pairs.length, 12);
	assert.deepEqual(
		result.comparison.map((a) => [a.arm, a.original, a.final, a.losses]),
		[
			["M0", 1, 0, 1],
			["M1", 4, 0, 4],
		],
	);
	assert.deepEqual(replayFinalAgent(dir), result);
	await assert.rejects(runFinalAgent(dir, "FAKE_KEY", requestForRun), /EEXIST/);
	const path = join(dir, "observations.jsonl");
	const text = readFileSync(path, "utf8");
	assert.doesNotMatch(text, /FAKE_KEY|synthetic-error/);
	writeFileSync(path, text.replace(/"firstInputSha256":"\w+"/, '"firstInputSha256":"changed"'));
	assert.throws(() => replayFinalAgent(dir));
	assert.equal(block.mock.callCount(), 0);
});
