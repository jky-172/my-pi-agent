// Exercise the line-only transport, host rehydration and budget entirely offline with scripted SSE frames.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openLinesBudget, replayGroundedBudget, replayLinesBudget } from "../scripts/evaluation/final-budget.ts";
import { replayLinesPublic, runLinesPublic } from "../scripts/evaluation/final-public.ts";
import { runLinesSynthetic } from "../scripts/evaluation/final-synthetic.ts";
import { groundedRoot } from "../scripts/grounded/freeze.ts";
import { flashModel } from "../src/agent/model.ts";

const tariff = [
	["input", "0.000800"],
	["cached-input", "0.000230"],
	["output", "0.002800"],
].map(([side, price]) => ({
	playgroundName: flashModel,
	componentCode: `${side}-tokens`,
	realTimePriceCnyUnit: price,
	unitZhCnName: "K tokens",
}));

function reply(value: object, tool?: string) {
	const body = JSON.stringify(value);
	const delta = tool
		? { tool_calls: [{ index: 0, id: `call-${tool}`, type: "function", function: { name: tool, arguments: body } }] }
		: { content: body };
	const frame = {
		model: flashModel,
		choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: tool ? "tool_calls" : "stop" }],
		usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
	};
	return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
		headers: { "Content-Type": "text/event-stream" },
	});
}

test("preflight rehydrates numbered agent and public responses and preserves failed attempts", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const root = mkdtempSync(join(tmpdir(), "pa-lines-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	let publicCalls = 0;
	const offline: typeof fetch = async (url, init) => {
		if (url === "https://www.siliconflow.cn/pricing") return Response.json(tariff);
		const payload = JSON.parse(String(init?.body));
		assert.equal(payload.model, flashModel);
		for (const message of payload.messages)
			assert.doesNotMatch(String(message.content), /"basis"|"targets"|"pending"|exact_match|no_matching_import/);
		const input = JSON.parse(
			payload.messages
				.find((m: { role: string }) => m.role === "user")
				.content.split("\n")
				.at(-1),
		);
		const { packageName, targetVersion, installedVersion, releases } = input;
		if (!installedVersion) return reply({ packageName }, "read_dependency");
		if (!releases.length) return reply({ packageName, targetVersion }, "fetch_release_range");
		const [{ lines, ref }] = releases;
		if (!payload.tools) {
			assert.equal(payload.response_format.json_schema.name, "release_lines");
			assert.equal(payload.messages.length, 2);
		}
		if (input.repository) {
			publicCalls++;
			assert(!payload.tools);
			if (publicCalls === 1) return Response.json({ error: { message: "offline" } }, { status: 503 });
			if (publicCalls === 2 || publicCalls === 3)
				return reply({
					reviewed: [ref],
					changes: [
						{
							evidenceRef: ref,
							line: publicCalls === 2 ? 4 : 999,
							changeType: "deprecation",
							exportName: "VisitorKeyMap",
							importPath: null,
						},
					],
				});
			return reply({ reviewed: [ref], changes: [] });
		}
		// This test double uses the quoted tokens in the four input texts. It never reads labels.
		const [line, source]: [number, string] = lines.find(([, text]: [number, string]) => text.includes("`"));
		const tokens = source.split("`").filter((_, i) => i % 2);
		const importPath = tokens.find((s) => s.includes("/"));
		const exportName = tokens.find((s) => s !== importPath);
		if (payload.tools) return reply({ packageName, exportName, importPath }, "find_symbol_usage");
		return reply({
			reviewed: [ref],
			changes: [{ evidenceRef: ref, line, changeType: "removal", exportName, importPath: importPath ?? null }],
		});
	};
	await assert.rejects(openLinesBudget(root, "public", offline), /review_batch_order/);
	const tasks = await openLinesBudget(root, "synthetic", offline);
	const synthetic = await runLinesSynthetic(
		join(root, "synthetic"),
		"offline",
		tasks.requestForRun,
		join(groundedRoot, "synthetic-input"),
	);
	await tasks.finish();
	assert.equal(synthetic.marks.length, 8);
	assert.deepEqual(
		synthetic.marks.filter((m) => !m.multiStepComplete),
		[],
	);
	assert.equal(synthetic.groups.M0.sent, 16);
	assert.equal(synthetic.groups.M1.sent, 8);
	const claims = await openLinesBudget(root, "public", offline);
	const source = join(groundedRoot, "public");
	const directory = join(root, "public");
	const scores = await runLinesPublic(directory, "offline", claims.requestForRun, source);
	await claims.finish();
	assert.equal(publicCalls, 8);
	assert.equal(scores.after.arms[1].valid, 6);
	assert.equal(scores.after.rows[1].B.tp, 1);
	assert.equal(scores.after.rows[2].reason, "invalid_evidence_line");
	assert.equal(scores.after.rows[2].B.fn, 1);
	assert.deepEqual(scores.after, scores.before);
	const ledger = replayLinesBudget(root);
	assert.equal(ledger.initialMicroCny, replayGroundedBudget(groundedRoot).budgetUsedMicroCny);
	assert.equal(ledger.requests, 32);
	assert.equal(ledger.heldMicroCny, 149_914);
	assert.equal(ledger.knownRequests, 31);
	assert.equal(network.mock.callCount(), 0);
	const file = join(directory, "attempts.jsonl");
	const rows = readFileSync(file, "utf8").trimEnd().split("\n");
	const record = JSON.parse(rows[1]);
	assert.equal(record.lines.changes[0].line, 4);
	assert.match(record.candidate.changes[0].evidenceSnippet, /https:\/\/github.com/);
	record.lines.changes[0].line = 1;
	rows[1] = JSON.stringify(record);
	writeFileSync(file, `${rows.join("\n")}\n`);
	await assert.rejects(replayLinesPublic(directory, source), /line_evidence_mismatch/);
});
