// Run both independent sampling plans through the ordinary host with a failing offline transport.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { finalArchive } from "../scripts/evaluation/final-freeze.ts";
import { runReviewPublic } from "../scripts/evaluation/final-public.ts";
import { runReviewSynthetic } from "../scripts/evaluation/final-synthetic.ts";
import { reviewRoot } from "../scripts/evaluation/review-freeze.ts";

function isolated(t: TestContext) {
	const external = t.mock.method(globalThis, "fetch", () => {
		throw new Error("no network allowed");
	});
	const root = mkdtempSync(join(tmpdir(), "pa-review-preflight-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const sent: string[] = [];
	const requestForRun =
		(id: string): typeof fetch =>
		async (_url, init) => {
			const { messages } = JSON.parse(String(init?.body));
			for (const message of messages)
				assert.doesNotMatch(String(message.content), /"basis"|"targets"|"pending"|exact_match|no_matching_import/);
			sent.push(id);
			return Response.json({ error: { message: "offline" } }, { status: 503 });
		};
	const check = () => {
		assert.equal(external.mock.callCount(), 0);
		assert.equal(sent.length, 8);
		assert.equal(new Set(sent).size, 8);
	};
	return { dir: join(root, "batch"), requestForRun, check };
}

test("synthetic projects do not overlap and failures are counted once per arm", async (t) => {
	const { dir, requestForRun, check } = isolated(t);
	const read = (root: string) => JSON.parse(readFileSync(join(root, "synthetic-input/inputs.json"), "utf8"));
	const all = [...read(finalArchive), ...read(reviewRoot)];
	for (const key of ["projectId", "packageName", "source", "file"])
		assert.equal(new Set(all.map((r) => r[key])).size, 8, key);
	for (const key of ["repository", "releaseId", "rawBody"])
		assert.equal(new Set(all.map((r) => r.release[key])).size, 8, key);
	const batch = await runReviewSynthetic(dir, "offline", requestForRun);
	check();
	assert.equal(batch.marks.length, 8);
	assert(batch.marks.every((m) => !m.multiStepComplete));
});

test("public release and label validation precedes inference and failed responses remain in the denominator", async (t) => {
	const { dir, requestForRun, check } = isolated(t);
	const batch = await runReviewPublic(dir, "offline", requestForRun, join(reviewRoot, "public"));
	check();
	for (const { arms } of [batch.before, batch.after]) {
		assert.equal(arms[1].valid, 0);
		assert.equal(arms[2].inputs, 8);
		assert.equal(
			arms[2].fn,
			batch.consensus.reduce((n, r) => n + r.targets.length, 0),
		);
	}
});
