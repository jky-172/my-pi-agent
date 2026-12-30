// Registers constructed inputs and labels for a synthetic mechanism check.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Site } from "../npm-p0/week3/score.ts";
import type { Input } from "./policy.ts";

type Primary = "callTop3" | "formatRecall";
export type Expected = { calls: Site[]; risk: boolean };
export type Group = {
	id: string;
	batch: "history" | "calibration" | "aligned" | "shifted";
	primary: Primary;
	development: Input[];
	heldOut: Input[];
};

type Shape =
	| "alias"
	| "namespace"
	| "subpath"
	| "callback"
	| "block"
	| "nested"
	| "factory"
	| "loop"
	| "load"
	| "lazy"
	| "sideEffect"
	| "loadSubpath"
	| "reorder"
	| "rename"
	| "method"
	| "return"
	| "assign"
	| "wrapper"
	| "conditional";

function sample(name: string, shape: Shape, control?: string[]) {
	const entry = shape === "subpath" || shape === "loadSubpath" ? `${name}/parse` : name;
	const lines = [`import { other } from "${name}";`, "other.first;", "other.second;"];
	let common: string[];
	let calls: Site[] = [];
	const call = (file: string, line: number, column: number, exportName: string, members: string[] = []): Site => ({
		file,
		line,
		column,
		kind: "call",
		entry,
		exportName,
		members,
	});
	let risk = false;
	let release = "second";
	const load = `require("${entry}")`;
	if (control) {
		common = control.map((line) => line.replaceAll("LOAD", load));
	} else {
		switch (shape) {
			case "alias":
				common = [
					`const { parse: decode } = require("${entry}");`,
					"decode();",
					"function shadow(decode) { decode(); }",
				];
				calls = [call("a.cjs", 2, 1, "parse")];
				break;
			case "namespace":
				common = [`const api = require("${entry}");`, "const value = api.parse(1);"];
				calls = [call("a.cjs", 2, 15, "*", ["parse"])];
				break;
			case "subpath":
				common = [
					"function parseInput(value) {",
					`  const { parse } = require("${entry}");`,
					"  return parse(value);",
					"}",
				];
				calls = [call("a.cjs", 3, 10, "parse")];
				break;
			case "callback":
				common = [`const { parse: read } = ${load};`, "items.map(x => read(x));"];
				calls = [call("a.cjs", 2, 16, "parse")];
				break;
			case "block":
				common = ["if (ready) {", `  const lib = ${load};`, "  lib.parse();", "}"];
				calls = [call("a.cjs", 3, 3, "*", ["parse"])];
				break;
			case "nested":
				common = [`const { parse } = ${load};`, "save(parse(input));"];
				calls = [call("a.cjs", 2, 6, "parse")];
				break;
			case "factory":
				common = [`const mod = ${load};`, "module.exports = x => mod.parse(x);"];
				calls = [call("a.cjs", 2, 23, "*", ["parse"])];
				break;
			case "loop":
				common = [`const { parse: read } = ${load};`, "for (const x of xs) read(x);"];
				calls = [call("a.cjs", 2, 21, "parse")];
				break;
			case "load":
			case "lazy":
			case "sideEffect":
			case "loadSubpath":
				risk = true;
				common = [
					{
						load: `const mod = ${load};`,
						lazy: `function start() { return ${load}; }`,
						sideEffect: `if (ready) ${load};`,
						loadSubpath: `module.exports = ${load};`,
					}[shape],
				];
				break;
			case "reorder":
			case "rename":
			case "method":
			case "return":
			case "assign":
			case "wrapper":
			case "conditional": {
				common = [`${load};`];
				release = shape === "conditional" ? "second" : "parse input";
				const [expression, column] = (
					{
						reorder: ["parse();", 1],
						rename: ["read(data);", 1],
						method: ["export const reader = () => parse();", 29],
						return: ["function go() { return parse(); }", 24],
						assign: ["const value = parse();", 15],
						wrapper: ["save(parse());", 6],
						conditional: ["if (ready) parse();", 12],
					} as const
				)[shape];
				lines.push(`import { ${shape === "rename" ? "parse as read" : "parse"} } from "${entry}";`, expression);
				calls = [call("z.mjs", 5, column, "parse")];
				break;
			}
		}
	}
	const pkg = (migration: boolean): Input["before"] => {
		const route = { import: "./api.mjs", require: migration ? "./api.mjs" : "./api.cjs" };
		return [
			["package.json", JSON.stringify({ exports: { ".": route, "./parse": route } })],
			["api.mjs", "export const other = {}; export const parse = () => 1;"],
			["api.cjs", "module.exports = { parse: () => 1 };"],
		];
	};
	const input: Input = {
		name,
		client: {
			snapshot: name,
			gaps: [],
			files: [
				{ file: "a.cjs", source: common.join("\n") },
				{ file: "z.mjs", source: lines.join("\n") },
			],
		},
		before: pkg(false),
		// A format change behind a shadowed require must not trigger a warning.
		after: pkg(risk || (!!control && shape === "sideEffect")),
		bodies: [release],
	};
	return { input, expected: { calls, risk } };
}

// Each split gets a different control. Local functions, mutable bindings and
// nonliteral loads must never turn into calls on the target package.
const controls = [
	[
		"function wrap(require) { const { parse: decode } = LOAD; decode(); }",
		"let { parse: decode } = LOAD;",
		"decode();",
		"const dynamic = require(process.env.PACKAGE);",
		"dynamic.parse();",
	],
	["const api = LOAD;", "function f(api) { api.parse(); }"],
	["const { parse } = LOAD;", "function shadow(parse) { parse(); }"],
	["let mod = LOAD;", "mod = other;", "mod.parse();"],
	["const api = require(pkg);", "api.parse();"],
	["const { parse } = LOAD;", "const run = parse => parse();"],
	["const mod = LOAD;", "items.map(mod => mod.parse());"],
	["function run(require) { const api = LOAD; api.parse(); }"],
	["const { parse: read } = LOAD;", "{ const read = local; read(); }"],
	["const api = LOAD;", "api.parse;"],
	["const { parse } = require(getName());", "parse();"],
	["const mod = LOAD;", "function call() { const mod = local; mod.parse(); }"],
	["var { parse } = LOAD;", "parse();"],
	["function f() { const require = local; const mod = LOAD; mod.parse(); }"],
	["const api = LOAD;", "for (const api of items) api.parse();"],
	["const { parse } = LOAD;", "send(parse);"],
	["const api = require(prefix + suffix);", "api.parse();"],
];

export function register() {
	const groups: Group[] = [];
	const labels: Record<string, Expected> = {};
	let index = 0;
	function add(id: string, batch: Group["batch"], primary: Primary, development: Shape[], heldOut?: Shape[]) {
		function cases(shapes: Shape[]) {
			const control = controls[index++];
			assert(control, "missing_control");
			const inputs = [...shapes, shapes[0]].map((shape, i) => {
				const name = `pkg-${createHash("sha256").update(`week5-02/${index}/${i}`).digest("hex").slice(0, 13)}`;
				const { input, expected } = sample(name, shape, i === shapes.length ? control : undefined);
				assert(!Object.hasOwn(labels, input.client.snapshot), "duplicate_snapshot");
				labels[input.client.snapshot] = expected;
				return input;
			});
			if (index % 2 === 0) inputs.reverse();
			return inputs;
		}
		groups.push({
			id,
			batch,
			primary,
			development: cases(development),
			heldOut: heldOut ? cases(heldOut) : [],
		});
	}
	add("h-alias", "history", "callTop3", ["alias"]);
	add("h-namespace", "history", "callTop3", ["namespace"]);
	add("h-subpath", "history", "callTop3", ["subpath"]);
	add("c-call", "calibration", "callTop3", ["callback"]);
	add("c-tie", "calibration", "callTop3", ["reorder"]);
	add("a-call", "aligned", "callTop3", ["block"], ["nested"]);
	add("a-mixed", "aligned", "callTop3", ["factory", "method"], ["loop", "return"]);
	add("a-tie", "aligned", "callTop3", ["rename"], ["assign"]);
	add("s-load", "shifted", "formatRecall", ["load"], ["lazy"]);
	add("s-entry", "shifted", "formatRecall", ["sideEffect"], ["loadSubpath"]);
	add("s-miss", "shifted", "callTop3", ["wrapper"], ["conditional"]);
	return { groups, labels };
}
