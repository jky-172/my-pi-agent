// Reconstruct a fixed BFCL V4 subset from the three Git blobs. No network, tools or reference answers in the payload.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { arr, compile, lit, map, obj, oneOf, opt, str, tuple, unknown as value } from "@earendil-works/pi-schema";

export const revision = "f7cf7359b7ac615a0b294831c5ba2bc95ee4a000";
export const sourceRoot = `https://github.com/ShishirPatil/gorilla/tree/${revision}/berkeley-function-call-leaderboard/bfcl_eval/data`;
export const sources = {
	multiple: { file: "BFCL_v4_multiple.json", blob: "83643fa853e7a29a50e7303b0279284c37dd63c8", count: 200 },
	irrelevance: { file: "BFCL_v4_irrelevance.json", blob: "0077629949f2d52734cef2f110b0d040d8c47554", count: 240 },
	answers: {
		file: "possible_answer/BFCL_v4_multiple.json",
		blob: "1f2f1fbfd9b7c8859ef5a92d6c18b0a6b2bc2663",
		count: 200,
	},
};
export const generation = {
	model: "Qwen/Qwen3-8B",
	temperature: 0,
	enable_thinking: false,
	max_tokens: 2048,
	stream: true,
	stream_options: { include_usage: true },
} as const;
export type BfclModel = typeof generation.model | "zai-org/GLM-5.3";
export function sha256(text: string) {
	return createHash("sha256").update(text).digest("hex");
}

export function selectBfcl() {
	return (["multiple", "irrelevance"] as const).flatMap((category) =>
		Array.from({ length: sources[category].count - 1 }, (_, n) => {
			const id = `${category}_${n + 1}`;
			return { id, hash: sha256(`pa-w9-v1/${id}`) };
		})
			.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
			.slice(0, 10)
			.map((entry) => entry.id),
	);
}

const text = str({ minLength: 1 });
const property = obj(
	{
		type: oneOf(["float", "integer", "boolean", "array", "string"]),
		description: text,
		items: opt(obj({ type: oneOf(["integer", "string"]) }, { open: true })),
	},
	{ open: true },
);
const question = compile(
	obj({
		id: text,
		question: tuple([tuple([obj({ role: lit("user"), content: text })])]),
		function: arr(
			obj({
				name: text,
				description: text,
				parameters: obj({ type: lit("dict"), properties: map(property), required: arr(text) }),
			}),
			{ minItems: 1 },
		),
	}),
);
const answer = compile(obj({ id: text, ground_truth: tuple([map(map(arr(value(), { minItems: 1 })))]) }));

function load(file: keyof typeof sources) {
	// The GitHub exporter appends a single LF. Match the original Git blob including all internal whitespace.
	const body = readFileSync(
		new URL(`../../.artifacts/evaluation/sources/${file}.jsonl`, import.meta.url),
		"utf8",
	).replace(/\n$/, "");
	const blob = createHash("sha1")
		.update(`blob ${Buffer.byteLength(body)}\0`)
		.update(body)
		.digest("hex");
	const { count, blob: expected } = sources[file];
	assert.equal(blob, expected, `Unexpected BFCL source ${file}`);
	const lines = body.split("\n");
	assert.equal(lines.length, count);
	const byId = new Map<string, string>();
	for (const line of lines) byId.set(JSON.parse(line).id, line);
	assert.equal(byId.size, count);
	const group = file === "answers" ? "multiple" : file;
	for (let i = 0; i < count; i++) assert(byId.has(`${group}_${i}`));
	return byId;
}

export function projectBfcl(raw: string, reference?: string, model: BfclModel = generation.model) {
	const input: unknown = JSON.parse(raw);
	assert(question.check(input), "Unsupported BFCL format");
	const { id } = input;
	const tools = input.function.map(({ name, description, parameters }) => {
		const properties = Object.fromEntries(
			Object.entries(parameters.properties).map(([key, prop]) => [
				key,
				prop.type === "float" ? { ...prop, type: "number" } : prop,
			]),
		);
		const wire = name.replaceAll(".", "_");
		assert(/^[a-zA-Z0-9_-]{1,64}$/.test(wire));
		return {
			type: "function",
			function: { name: wire, description, parameters: { ...parameters, type: "object", properties } },
		};
	});
	assert.equal(new Set(tools.map((t) => t.function.name)).size, tools.length, "Function name collision");
	const body = JSON.stringify({ ...generation, model, messages: input.question[0], tools, tool_choice: "auto" });
	const common = {
		id,
		sourceSha256: sha256(raw),
		bodySha256: sha256(body),
		names: tools.map((tool, i) => ({ wire: tool.function.name, original: input.function[i].name })),
	};
	if (id.startsWith("irrelevance_")) {
		assert.equal(reference, undefined);
		return { body, spec: { ...common, kind: "irrelevance" as const } };
	}
	assert(reference && id.startsWith("multiple_"));
	const gold: unknown = JSON.parse(reference);
	assert(answer.check(gold) && gold.id === id);
	const pairs = Object.entries(gold.ground_truth[0]);
	assert.equal(pairs.length, 1);
	const [target, options] = pairs[0];
	const tool = tools.find((t) => t.function.name === target.replaceAll(".", "_"))?.function;
	assert(tool && input.function.some((fn) => fn.name === target));
	assert.deepEqual(new Set(Object.keys(options)), new Set(Object.keys(tool.parameters.properties)));
	const rules = Object.entries(options).map(([key, values]) => {
		const prop = tool.parameters.properties[key];
		const omit = values.includes("") && !tool.parameters.required.includes(key);
		const allowed = values.filter((v) => v !== "");
		assert(allowed.length > 0);
		return { key, type: prop.type, item: prop.items?.type ?? null, omit, allowed };
	});
	return {
		body,
		spec: { ...common, kind: "multiple" as const, answerSha256: sha256(reference), wire: tool.name, rules },
	};
}

export type BfclCase = ReturnType<typeof projectBfcl>["spec"];

export function prepareBfcl(model: BfclModel = generation.model) {
	const multiple = load("multiple");
	const irrelevance = load("irrelevance");
	const answers = load("answers");
	// Two format checks, always excluded from scoring and requests.
	const get = (id: string) => {
		const line = multiple.get(id) ?? irrelevance.get(id);
		assert(line);
		return projectBfcl(line, answers.get(id), model);
	};
	assert.equal(get("multiple_0").spec.kind, "multiple");
	assert.equal(get("irrelevance_0").spec.kind, "irrelevance");
	return selectBfcl().map(get);
}
