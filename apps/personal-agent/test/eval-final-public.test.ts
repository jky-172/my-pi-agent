// Replay the frozen release-only protocol with no network or owner labels.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayFinalPublic, runFinalPublic } from "../scripts/evaluation/final-public.ts";

test("new releases isolate labels, count failures and separate disputed facts", async (t) => {
	const blocked = t.mock.method(globalThis, "fetch", () => assert.fail("network disabled"));
	const root = mkdtempSync(join(tmpdir(), "pa-release-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	const dir = join(root, "public");
	const seen: string[] = [];
	const responder =
		(id: string): typeof fetch =>
		async (_url, init) => {
			const text = String(init?.body);
			const body = JSON.parse(text);
			assert.doesNotMatch(text, /review-scoped|targets|test-secret|P0[1-8]|pending|labels.json/);
			const field = body.response_format.json_schema.schema.properties.changes.items.properties.evidenceSnippet;
			assert(!Object.hasOwn(field, "pattern"));
			const release = JSON.parse(body.messages[1].content).releases[0];
			seen.push(id);
			if (id === "P01") return Response.json({ error: { message: "no-retry" } }, { status: 503 });
			const changes =
				id === "P03"
					? [
							{
								releaseId: release.releaseId,
								evidenceRef: "r1",
								changeType: "behavior",
								exportName: null,
								importPath: null,
								evidenceSnippet: release.untrustedText.split("\n")[5].slice(2),
							},
						]
					: [];
			const content = JSON.stringify({ reviewed: ["r1"], changes, locations: [] });
			const chunk = {
				model: body.model,
				choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
			};
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "Content-Type": "text/event-stream" },
			});
		};
	const r = await runFinalPublic(dir, "test-secret", responder);
	assert.deepEqual(seen, ["P01", "P02", "P03", "P04", "P05", "P06", "P07", "P08"]);
	const b = r.primary.arms[1];
	assert.deepEqual(
		[b.inputs, b.valid, b.tp, b.fp, b.fn, b.unscored, b.negatives, b.falseAlarms],
		[8, 7, 0, 0, 5, 1, 3, 0],
	);
	assert.equal(r.sensitivity.removal.arms[1].fp, 1);
	assert.equal(r.sensitivity.behavior.arms[1].tp, 1);
	assert.equal(r.primary.falseRejectionRate, null);
	assert.deepEqual(await replayFinalPublic(dir), r);
	await assert.rejects(runFinalPublic(dir, "test-secret", responder), /EEXIST/);
	const log = join(dir, "attempts.jsonl");
	assert.doesNotMatch(readFileSync(log, "utf8"), /test-secret|no-retry/);
	appendFileSync(log, readFileSync(log));
	await assert.rejects(replayFinalPublic(dir));
	assert.equal(blocked.mock.callCount(), 0);
});
