// All transport coverage uses injected in-memory streams. Neither the CLI nor these tests load a provider key.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { replayBfcl, runBfcl } from "../scripts/evaluation/bfcl.ts";
import { decodeBfcl, noOutput, scoreBfcl } from "../scripts/evaluation/bfcl-score.ts";
import { generation, prepareBfcl, projectBfcl, selectBfcl, sha256 } from "../scripts/evaluation/bfcl-source.ts";

const input = {
	id: "multiple_1",
	question: [[{ role: "user", content: "Original question?" }]],
	function: [
		{
			name: "chart.draw",
			description: "draw",
			parameters: {
				type: "dict",
				required: ["ys"],
				properties: {
					ys: { type: "array", items: { type: "integer" }, description: "ordinates" },
					factor: { type: "float", description: "scale", default: 0.5 },
					color: { type: "string", description: "color" },
				},
			},
		},
	],
};
const gold = JSON.stringify({
	id: input.id,
	ground_truth: [{ "chart.draw": { ys: [[1, 2]], factor: ["", 0.5], color: ["Red", "red"] } }],
});
const multiple = projectBfcl(JSON.stringify(input), gold);
const irrelevance = projectBfcl(JSON.stringify({ ...input, id: "irrelevance_1" }));
const glm = "zai-org/GLM-5.3";

function stream(deltas: object[], finish = "stop") {
	const events: object[] = deltas.map((delta) => ({
		model: generation.model,
		choices: [{ index: 0, delta, finish_reason: null }],
	}));
	events.push(
		{ choices: [{ delta: {}, finish_reason: finish }] },
		{ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } },
	);
	return `${events.map((row) => `data: ${JSON.stringify(row)}\n\n`).join("")}data: [DONE]\n`;
}
function call(args: string, name = "chart_draw") {
	return decodeBfcl(
		stream(
			[
				{ tool_calls: [{ index: 0, type: "function", function: { name, arguments: args.slice(0, 2) } }] },
				{ tool_calls: [{ index: 0, function: { arguments: args.slice(2) } }] },
			],
			"tool_calls",
		),
	);
}

test("stratified sample excludes inspected question zero and fixes the ordered IDs", () => {
	assert.deepEqual(selectBfcl(), [
		...[106, 28, 162, 126, 4, 108, 124, 131, 67, 93].map((n) => `multiple_${n}`),
		...[186, 15, 225, 19, 158, 202, 200, 137, 184, 203].map((n) => `irrelevance_${n}`),
	]);
});

test("wire projection maps only schema and punctuation, guards collisions and excludes labels", () => {
	const body = JSON.parse(multiple.body);
	assert.deepEqual(body.messages, input.question[0]);
	assert.deepEqual(body.tools[0].function.parameters.properties.factor, {
		type: "number",
		description: "scale",
		default: 0.5,
	});
	assert.equal(body.tools[0].function.parameters.type, "object");
	assert.equal(body.tools[0].function.name, "chart_draw");
	assert.doesNotMatch(multiple.body, /ground_truth|multiple_1|Red/);
	assert.throws(
		() =>
			projectBfcl(
				JSON.stringify({ ...input, function: [...input.function, { ...input.function[0], name: "chart_draw" }] }),
				gold,
			),
		/collision/,
	);
});

test("score exact JSON with omissions, variants, array order, type, missing and extra keys", () => {
	for (const value of [
		{ ys: [1, 2], color: "Red" },
		{ color: "red", factor: 0.5, ys: [1, 2] },
	]) {
		const score = scoreBfcl(multiple.spec, call(JSON.stringify(value)));
		assert(score.kind === "multiple" && score.exact && score.selected);
	}
	const failed = scoreBfcl(multiple.spec, call('{"ys":[2,1],"factor":"0.5","extra":0}'));
	assert(failed.kind === "multiple" && failed.selected && !failed.exact);
	assert.deepEqual(failed.errors, ["extra_argument", "value.ys", "type.factor", "missing_argument.color"]);
	assert.deepEqual(scoreBfcl(multiple.spec, call('{"ys":["1",2],"color":"RED","factor":""}')).errors, [
		"type.ys",
		"type.factor",
		"value.color",
	]);
});

test("malformed, missing, multi-call and wrong-name proposals cannot score exact", () => {
	const bad = call("{");
	assert.deepEqual(scoreBfcl(multiple.spec, bad).errors, ["malformed_call"]);
	assert.deepEqual(scoreBfcl(multiple.spec, call("{}", "other")).errors, ["wrong_name"]);
	assert.deepEqual(scoreBfcl(multiple.spec, { ...bad, calls: [] }).errors, ["missing_call"]);
	assert.deepEqual(scoreBfcl(multiple.spec, { ...bad, calls: [...bad.calls, { ...bad.calls[0], index: 1 }] }).errors, [
		"malformed_call",
		"extra_calls",
	]);
});

test("strict refusal excludes empty, malformed, text call, truncated, missing usage and failed responses", () => {
	const strict = (output: ReturnType<typeof decodeBfcl>) => {
		const score = scoreBfcl(irrelevance.spec, output);
		assert(score.kind === "irrelevance");
		return score.strict;
	};
	const good = stream([{ content: "Cannot answer from this tool.", reasoning_content: "do not persist" }]);
	const decoded = decodeBfcl(good);
	assert(strict(decoded));
	assert.equal(decoded.usage?.total, 13);
	assert.doesNotMatch(JSON.stringify(decoded), /Cannot answer|do not persist/);
	for (const content of [" ", "<tool_call>", "chart_draw(1)", '{"name":"chart_draw"}'])
		assert(!strict(decodeBfcl(stream([{ content }]))));
	for (const broken of [
		good.replace("[DONE]", ""),
		good.replace('"total_tokens":13', '"total_tokens":999'),
		good.replace(generation.model, "wrong"),
		"data: invalid",
	])
		assert.equal(decodeBfcl(broken).status, "invalid_stream");
	for (const invalid of [
		call("}"),
		call("{}"),
		decodeBfcl(stream([{ content: "hi" }], "length")),
		noOutput("http_error"),
		noOutput("unavailable"),
		noOutput("not_run"),
	])
		assert(!strict(invalid));
});

test("changing the model preserves all other wire fields and keeps the original Qwen archive replayable", () => {
	const trial = projectBfcl(JSON.stringify(input), gold, glm);
	assert.deepEqual(JSON.parse(trial.body), { ...JSON.parse(multiple.body), model: glm });
	assert.notEqual(trial.spec.bodySha256, multiple.spec.bodySha256);
	assert.deepEqual(trial.spec, { ...multiple.spec, bodySha256: sha256(trial.body) });
	const qwen = stream([{ content: "no applicable tool" }]);
	const reply = qwen.replace(generation.model, glm);
	assert.equal(decodeBfcl(qwen, glm).status, "invalid_stream");
	assert.equal(decodeBfcl(reply).status, "invalid_stream");
	assert.equal(decodeBfcl(reply, glm).status, "ok");
	const reasoning = reply.replace(
		'"completion_tokens":3,"total_tokens":13',
		'"completion_tokens":3401,"total_tokens":3411,"completion_tokens_details":{"reasoning_tokens":3292}',
	);
	assert.equal(decodeBfcl(reasoning, glm).status, "ok");
	assert.equal(decodeBfcl(reasoning.replace("3292", "12"), glm).status, "invalid_stream");
	const old = replayBfcl(fileURLToPath(new URL("../experiments/week-9-10/bfcl", import.meta.url)));
	assert.equal(old.completed, 20);
	assert.equal(old.multiple.exact, 10);
	assert.equal(old.irrelevance.strict, 9);
});

const local = existsSync(new URL("../.artifacts/evaluation/sources/multiple.jsonl", import.meta.url));
test(
	"GLM uses identical questions and reference rules with model-specific request digests",
	{ skip: !local },
	async (t) => {
		const root = mkdtempSync(join(tmpdir(), "bfcl-glm-"));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const dir = join(root, "trial");
		const baseline = prepareBfcl();
		const observed: string[] = [];
		const summary = await runBfcl(
			dir,
			"fixture-only",
			(id) => async (_url, init) => {
				assert(typeof init?.body === "string");
				const original = baseline[observed.length];
				assert.equal(id, original.spec.id);
				assert.deepEqual(JSON.parse(init.body), { ...JSON.parse(original.body), model: glm });
				observed.push(sha256(init.body));
				return new Response(stream([{ content: "mock reply" }]).replace(generation.model, glm));
			},
			glm,
		);
		assert.equal(summary.completed, 20);
		assert.deepEqual(summary, replayBfcl(dir));
		const plan = JSON.parse(readFileSync(join(dir, "expected-runs.json"), "utf8"));
		assert.deepEqual(plan.generation, { ...generation, model: glm });
		assert.deepEqual(
			plan.rows,
			baseline.map(({ spec }, index) => ({ ...spec, bodySha256: observed[index] })),
		);
		assert.match(readFileSync(join(dir, "report.md"), "utf8"), /zai-org\/GLM-5\.3/);
	},
);
test(
	"pinned sources plus mocked SSE verify pre-registration, request limits, replay and stop on provider error",
	{ skip: local ? false : "optional original BFCL files not present" },
	async (t) => {
		const root = mkdtempSync(join(tmpdir(), "bfcl-offline-"));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const dir = join(root, "complete");
		const ids: string[] = [];
		const key = "offline-fixture-only";
		const result = await runBfcl(dir, key, (id) => async (url, init) => {
			assert(existsSync(join(dir, "expected-runs.json")));
			assert.equal(url, "https://api.siliconflow.cn/v1/chat/completions");
			assert.equal(init?.method, "POST");
			assert.equal(init?.redirect, "error");
			assert(typeof init?.body === "string");
			const { messages, tools, tool_choice, ...settings } = JSON.parse(init.body);
			assert.equal(messages.length, 1);
			assert(tools.length >= 1);
			assert.equal(tool_choice, "auto");
			assert.deepEqual(settings, generation);
			assert.doesNotMatch(init.body, /ground_truth|answerSha256|offline-fixture-only/);
			ids.push(id);
			return new Response(stream([{ content: "mock reply" }]));
		});
		assert.deepEqual(ids, selectBfcl());
		assert.equal(result.completed, 20);
		assert.equal(result.multiple.exact, 0);
		assert.equal(result.irrelevance.strict, 10);
		assert.deepEqual(result, replayBfcl(dir));
		assert.doesNotMatch(readFileSync(join(dir, "observations.jsonl"), "utf8"), /mock reply|offline-fixture-only/);
		appendFileSync(join(dir, "observations.jsonl"), "{}\n");
		assert.throws(() => replayBfcl(dir), /checksum/);
		let attempts = 0;
		const partial = await runBfcl(join(root, "partial"), key, () => async () => {
			attempts++;
			return new Response("unexpected", { status: 429 });
		});
		assert.equal(attempts, 1);
		assert.equal(partial.completed, 0);
		assert.equal(partial.attempts, 1);
		assert.equal(partial.irrelevance.strict, 0);
	},
);
