// Drive the production Pi wire adapter locally, including tool-to-final transitions before turn four.
import assert from "node:assert/strict";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { newJournal, runAnalysisAgent } from "../src/agent/analysis-agent.ts";
import { flashModel, settings, siliconFlow } from "../src/agent/model.ts";
import { save } from "../src/analysis/store.ts";
import { fixtures } from "../src/dataset.ts";
import { createAgentTools } from "../src/tools/agent-tools.ts";
import { safeRead } from "../src/tools/project.ts";
import { toolContext } from "./tool-context.ts";

type Reply = string | { exportName: string; importPath?: string };
const path = "example-sdk/legacy";
const lookup = { exportName: "parse", importPath: path };
const final = '{"reviewed":["r1"],"changes":[],"locations":[]}';
type Wire = {
	messages: { role: string; content: string; tool_call_id?: string }[];
	tools?: object[];
	response_format?: { json_schema: { name: string; strict: boolean } };
};

async function scenario(
	t: TestContext,
	body: string,
	replies: Reply[],
	env: NodeJS.ProcessEnv = {},
	previous?: string,
) {
	const context = toolContext(t);
	const journal = newJournal(context);
	const record = JSON.parse(safeRead(join(fixtures, "releases"), "legacy-2.json"));
	record.release.rawBody = body;
	const source = { kind: "offline" as const, refs: [save(context.directory, JSON.stringify(record))] };
	if (previous) {
		const earlier = JSON.parse(safeRead(join(fixtures, "releases"), "symbol.json"));
		earlier.release.rawBody = previous;
		source.refs.push(save(context.directory, JSON.stringify(earlier)));
	}
	const [dependency, range] = createAgentTools(context, source, undefined, journal.facts);
	const pkg = { packageName: "example-sdk" };
	await dependency.execute("lock", pkg);
	await range.execute("range", { ...pkg, targetVersion: "2.0.0" });
	assert(journal.facts.range);
	const config = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: "grounded", ...env });
	const requests: Wire[] = [];
	const runtime = siliconFlow(config, "local-key", async (_url, init) => {
		requests.push(JSON.parse(String(init?.body)));
		const reply = replies[requests.length - 1];
		assert(reply !== undefined, "unplanned request");
		const text = typeof reply === "string";
		const delta = text
			? { role: "assistant", content: reply }
			: {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: `q${requests.length}`,
							type: "function",
							function: { name: "find_symbol_usage", arguments: JSON.stringify({ ...pkg, ...reply }) },
						},
					],
				};
		const frame = { choices: [{ index: 0, delta, finish_reason: text ? "stop" : "tool_calls" }] };
		return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
			headers: { "Content-Type": "text/event-stream" },
		});
	});
	const result = await runAnalysisAgent({ config, context, runtime, journal, source, persist: async () => {} });
	assert.equal(requests.length, replies.length);
	assert.equal(journal.attempts.length, requests.length);
	assert(journal.attempts.every((a) => a.delivery === "sent" && a.settlement === "settled"));
	return { requests, result, journal };
}

const release = "Removed `parse` from `example-sdk/legacy`.";
const lines = { PA_FLASH_SCHEMA: "lines" };
const submission =
	'{"reviewed":["r1"],"changes":[{"evidenceRef":"r1","line":3,"changeType":"removal","exportName":"parse","importPath":"example-sdk/legacy"}]}';

test("numbered submissions skip the draft after lookup and exclude prior tool paths, positions and aliases", async (t) => {
	const body = `## Upgrade\r\n\r\nPreviously this caused crashes. ${release} Callers now have a simpler interface.`;
	const { requests, result, journal } = await scenario(t, body, [lookup, submission], lines);
	for (const schema of ["upstream", "semantic"]) {
		const run = await scenario(t, body, [lookup, submission], { PA_FLASH_SCHEMA: schema });
		assert.deepEqual(run.requests, requests);
		assert.equal(run.result, submission);
	}
	const [first, last] = requests;
	assert(first.tools?.length && !first.response_format);
	assert.equal(last.response_format?.json_schema.name, "release_lines");
	assert(!last.tools && last.response_format.json_schema.strict);
	assert.deepEqual(
		last.messages.map((m) => m.role),
		["system", "user"],
	);
	for (const request of [first, last]) {
		const user = request.messages.find((m) => m.role === "user");
		assert(user);
		const data = JSON.parse(user.content.slice(user.content.indexOf("\n") + 1));
		assert.deepEqual(data.releases[0].lines, [
			[1, "## Upgrade"],
			[2, ""],
			[3, body.split("\r\n")[2]],
		]);
		assert.equal(data.releases[0].releaseId, undefined);
	}
	assert.doesNotMatch(JSON.stringify(last), /parseLegacy|src\/index|locations|evidenceSnippet|find_symbol_usage/);
	assert.equal(journal.facts.queries.length, 1);
	assert.equal(result, submission);
	const archived = await scenario(t, body, [lookup, "draft", final]);
	assert(archived.requests[1].tools?.length);
	assert.equal(archived.requests[2].response_format?.json_schema.name, "release_candidate");
});

test("a package-only lookup cannot supply an upstream path to the final model request", async (t) => {
	const body = "### API\n\nRemoved `parse`. Earlier builds did not handle loops.";
	const { requests, journal } = await scenario(t, body, [{ exportName: "parse" }, submission], lines);
	assert(journal.facts.queries[0].matches.length > 0);
	const last = requests.at(-1);
	assert.equal(last?.response_format?.json_schema.name, "release_lines");
	assert.doesNotMatch(JSON.stringify(last), /example-sdk\/legacy|parseLegacy|draft/);
});

test("numbered evidence keeps tools for ambiguous, wrong-entry, incomplete or multi-release lookups", async (t) => {
	for (const [body, previous] of [
		["Removed `parse` and `stringify`."],
		[`${release} Also removed serialize.`],
		["Removed `parse` from `example-sdk`."],
		["Removed `parse`."],
		[`${release}\n${" ".repeat(8200)}`],
		[release, "Removed `read`."],
	] as const) {
		const { requests, result } = await scenario(t, body, [lookup, "PRIVATE_DRAFT", submission], lines, previous);
		assert(requests[1].tools?.length && !requests[1].response_format);
		assert.equal(requests[2].response_format?.json_schema.name, "release_lines");
		assert.doesNotMatch(JSON.stringify(requests), /PRIVATE_DRAFT/);
		assert.equal(result, submission);
	}
});

test("numbered submissions obey attempt limits and never execute tool calls on the final turn", async (t) => {
	const limited = await scenario(t, release, [submission], { ...lines, PA_MAX_ATTEMPTS: "1" });
	assert.equal(limited.requests[0].response_format?.json_schema.name, "release_lines");
	const oversized = await scenario(t, `${release}${"\n".repeat(8000)}`, [], lines);
	assert.equal(oversized.journal.stop, "context_limit");
	const { journal, result } = await scenario(t, release, [lookup, { exportName: "denied" }], lines);
	assert.equal(journal.stop, "unexpected_tool");
	assert.equal(journal.facts.queries.length, 1);
	assert.equal(result, undefined);
});

test("Flash commits a schema-only answer immediately after a complete lookup, preserving the tool pair", async (t) => {
	const {
		requests: [first, last],
		result,
	} = await scenario(t, release, [lookup, final]);
	assert(first.tools?.length && !first.response_format);
	assert(last.response_format?.json_schema.strict && !last.tools);
	assert(last.messages.some((m) => m.role === "tool" && m.tool_call_id === "q1"));
	assert.equal(result, final);
	const archived = await scenario(t, release, [lookup, final], { PA_FLASH_SCHEMA: "host" });
	assert(archived.requests[1].tools?.length && !archived.requests[1].response_format);
});

test("fact-aware completion follows the stored verifier and never trusts a query for the wrong entry", async (t) => {
	const body = "Version 2 drops the deprecated export `parse` from the public exports of `example-sdk/legacy`.";
	const current = await scenario(t, body, [lookup, final]);
	assert(current.requests[1].response_format?.json_schema.strict && !current.requests[1].tools);
	const partial = await scenario(t, body, [{ ...lookup, importPath: "example-sdk" }, lookup, final]);
	assert(partial.requests[1].tools?.length);
	assert(partial.requests[2].response_format?.json_schema.strict);
	const archived = await scenario(t, body, [lookup, "draft", final], { PA_FLASH_SCHEMA: "early" });
	assert(archived.requests[1].tools?.length && !archived.requests[1].response_format);
	assert(archived.requests[2].response_format?.json_schema.strict);
});

test("grounded completion checks literal query coverage independently of the prior sentence parser", async (t) => {
	const note = "The package `example-sdk/legacy` has retired its `parse` function.";
	const current = await scenario(t, note, [lookup, final]);
	assert(current.requests[1].response_format?.json_schema.strict && !current.requests[1].tools);
	const archived = await scenario(t, note, [lookup, "draft", final], { PA_FLASH_SCHEMA: "facts" });
	assert(archived.requests[1].tools?.length && !archived.requests[1].response_format);
	assert(archived.requests[2].response_format?.json_schema.strict);
});

test("grounded completion leaves tools for an ambiguous line, unparsed symbol or a second release", async (t) => {
	for (const [note, previous] of [
		["Removed `parse` and read from `example-sdk/legacy`."],
		["Retired `parse` and `read`."],
		[`${release}\nThe module has retired read.`],
		[release, "The module has retired read."],
	] as const) {
		const { requests, result } = await scenario(
			t,
			note,
			[lookup, { exportName: "read" }, "draft", final],
			{},
			previous,
		);
		assert(requests[1].tools?.length && !requests[1].response_format);
		assert(requests[2].tools?.length && !requests[2].response_format);
		assert(requests[3].response_format?.json_schema.strict && !requests[3].tools);
		assert.equal(result, final);
	}
});

test("multiple exports, wrong paths and narrow queries keep the lookup tool until obligations are met", async (t) => {
	for (const [note, first, last] of [
		[`${release}\nRemoved \`read\` from \`example-sdk/legacy\`.`, lookup, { ...lookup, exportName: "read" }],
		[release, { ...lookup, importPath: "example-sdk" }, lookup],
		["Removed `parse`.", lookup, { exportName: "parse" }],
	] as const) {
		const { requests, result } = await scenario(t, note, [first, last, final]);
		assert(requests[1].tools?.length && !requests[1].response_format);
		assert(!requests[2].tools && requests[2].response_format?.json_schema.strict);
		assert.equal(result, final);
	}
});

test("no-symbol early stop is only a draft and never enters a second request or the journal", async (t) => {
	const { requests, result, journal } = await scenario(t, "Docs: formatting.", ["PRIVATE_DRAFT", final]);
	assert(requests[1].response_format?.json_schema.strict && !requests[1].tools);
	assert.doesNotMatch(JSON.stringify([requests, journal]), /PRIVATE_DRAFT/);
	assert.equal(result, final);
	const limited = await scenario(t, release, [final], { PA_MAX_ATTEMPTS: "1" });
	assert(limited.requests[0].response_format?.json_schema.strict && !limited.requests[0].tools);
});

test("a tool call on a structured turn cannot execute or open another model request", async (t) => {
	const { journal, result } = await scenario(t, release, [lookup, { exportName: "unauthorized" }]);
	assert.equal(journal.stop, "unexpected_tool");
	assert.equal(journal.facts.queries.length, 1);
	assert.equal(result, undefined);
});
