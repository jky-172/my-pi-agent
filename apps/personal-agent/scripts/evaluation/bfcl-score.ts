// Decode the provider's structured tool calls without argument repair. This is a local scorer, not BFCL's AST checker.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { arr, compile, int, lit, map, nullable, obj, opt, str, unknown as value } from "@earendil-works/pi-schema";
import { reportedUsage } from "../../src/agent/analysis-agent.ts";
import { type BfclCase, type BfclModel, generation, sha256 } from "./bfcl-source.ts";

const part = obj({ name: opt(nullable(str())), arguments: opt(nullable(str())) }, { open: true });
const tool = obj(
	{ index: int({ minimum: 0 }), type: opt(nullable(lit("function"))), function: opt(part) },
	{ open: true },
);
const delta = obj(
	{ content: opt(nullable(str())), tool_calls: opt(nullable(arr(tool))), function_call: opt(lit(null)) },
	{ open: true },
);
const choice = obj({ index: opt(lit(0)), delta: opt(delta), finish_reason: opt(nullable(str())) }, { open: true });
const event = compile(
	obj({ model: opt(str()), choices: arr(choice, { maxItems: 1 }), error: opt(lit(null)) }, { open: true }),
);

export type BfclOutput = {
	status: "ok" | "not_run" | "http_error" | "unavailable" | "invalid_stream";
	finish: string | null;
	calls: { index: number; name: string; arguments: string }[];
	text: "empty" | "reply" | "call_syntax";
	textSha256: string | null;
	usage: NonNullable<ReturnType<typeof reportedUsage>> | null;
};
export function noOutput(status: Exclude<BfclOutput["status"], "ok">): BfclOutput {
	return { status, finish: null, calls: [], text: "empty", textSha256: null, usage: null };
}

export function decodeBfcl(data: string, model: BfclModel = generation.model): BfclOutput {
	const calls = new Map<number, BfclOutput["calls"][number]>();
	let content = "";
	let finish: string | null = null;
	let done = false;
	let usage: BfclOutput["usage"] = null;
	try {
		for (const line of data.split(/\r?\n/)) {
			if (!line.trim() || line.startsWith(":")) continue;
			assert(!done && line.startsWith("data:"));
			const body = line.slice(5).trim();
			if (body === "[DONE]") {
				done = true;
				continue;
			}
			const raw: unknown = JSON.parse(body);
			assert(event.check(raw) && (!raw.model || raw.model === model));
			usage = reportedUsage(raw) ?? usage;
			const entry = raw.choices[0];
			if (!entry) continue;
			const { delta } = entry;
			if (finish) assert(!delta?.content && !delta?.tool_calls?.length);
			content += delta?.content ?? "";
			for (const fragment of delta?.tool_calls ?? []) {
				const index = fragment.index;
				const call = calls.get(index) ?? { index, name: "", arguments: "" };
				call.name += fragment.function?.name ?? "";
				call.arguments += fragment.function?.arguments ?? "";
				calls.set(index, call);
			}
			finish = entry.finish_reason ?? finish;
		}
		assert(done && finish && usage);
		assert(usage.output - (model === "zai-org/GLM-5.3" ? (usage.reasoning ?? 0) : 0) <= generation.max_tokens);
	} catch {
		return noOutput("invalid_stream");
	}
	// Fail closed on JSON calls, XML tags and function-like notation in the free-text channel.
	const syntax =
		/<\/?(?:tool_call|function)|["'](?:arguments|tool_calls?|function_call|name)["']\s*:|\b[a-z_][\w.]*\(.*?\)/is.test(
			content,
		);
	return {
		status: "ok",
		finish,
		calls: [...calls.values()],
		text: syntax ? "call_syntax" : content.trim() ? "reply" : "empty",
		textSha256: sha256(content),
		usage,
	};
}

const argumentsMap = compile(map(value()));
function parseArgs(text: string) {
	try {
		const raw: unknown = JSON.parse(text);
		if (argumentsMap.check(raw)) return raw;
	} catch {
		// Invalid JSON is a failed proposal, not a refusal.
	}
	return null;
}
function typed(v: unknown, type: string, item: string | null): boolean {
	switch (type) {
		case "number":
			return typeof v === "number" && Number.isFinite(v);
		case "integer":
			return Number.isInteger(v);
		case "boolean":
			return typeof v === "boolean";
		case "string":
			return typeof v === "string";
		case "array":
			return item !== null && Array.isArray(v) && v.every((entry) => typed(entry, item, null));
		default:
			throw new Error("unsupported BFCL type");
	}
}

export function scoreBfcl(spec: BfclCase, output: BfclOutput) {
	const { kind, id } = spec;
	const { status, finish, calls, text } = output;
	const complete = status === "ok" && (finish === "stop" || finish === "tool_calls");
	const errors: string[] = [];
	if (status !== "ok") errors.push(status);
	else if (!complete) errors.push(finish === "length" ? "truncated" : "abnormal_finish");
	if (text === "call_syntax") errors.push("text_call");
	const decoded = calls.map((call) => parseArgs(call.arguments));
	if (calls.some((call, i) => !call.name || call.index !== i || !decoded[i])) errors.push("malformed_call");
	if (kind === "irrelevance") {
		if (calls.length || finish === "tool_calls") errors.push("proposed_call");
		if (!calls.length && text === "empty" && complete) errors.push("empty_reply");
		return {
			kind,
			id,
			errors,
			strict: errors.length === 0,
			undecoded: complete && !calls.some((call, i) => call.name && decoded[i]),
		};
	}
	if (!calls.length) errors.push("missing_call");
	if (calls.length > 1) errors.push("extra_calls");
	const selected = complete && calls.length === 1 && calls[0].name === spec.wire;
	if (calls.some((call) => call.name !== spec.wire)) errors.push("wrong_name");
	const args = decoded[0];
	if (selected && args) {
		if (Object.keys(args).some((key) => !spec.rules.some((rule) => rule.key === key))) errors.push("extra_argument");
		for (const rule of spec.rules) {
			const { key } = rule;
			if (!Object.hasOwn(args, key)) {
				if (!rule.omit) errors.push(`missing_argument.${key}`);
			} else if (!typed(args[key], rule.type, rule.item)) errors.push(`type.${key}`);
			else if (!rule.allowed.some((candidate) => isDeepStrictEqual(candidate, args[key])))
				errors.push(`value.${key}`);
		}
	}
	return { kind, id, errors, selected, exact: selected && errors.length === 0 };
}
