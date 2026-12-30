// Same-file CommonJS extensions must preserve call identity and reject ambiguous origins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bindingFacts } from "../scripts/rsi/gepa-funsearch/bindings.ts";
import { locationId } from "../src/analysis/call-index.ts";
import { frozenProgram } from "../src/analysis/frozen-program.ts";

function facts(source: string, file = "index.js", extra: { file: string; source: string }[] = []) {
	const client = { snapshot: "snapshot", files: [{ source, file }, ...extra], gaps: [] };
	return bindingFacts("pkg", client, frozenProgram(client.files));
}

test("static module calls retain distinct columns, entry and original member paths on the same line", () => {
	const source = '/* 𐐀 */ require("pkg/sub").run(); require("pkg")(); require("pkg").nested["start"]();';
	const rows = facts(source, "test/run.ts");
	assert.deepEqual(
		rows.map(({ kind, call }) => [kind, call.entry, call.exportName, call.members]),
		[
			["direct", "pkg/sub", "*", ["run"]],
			["direct", "pkg", "*", []],
			["direct", "pkg", "*", ["nested", "start"]],
		],
	);
	const columns = [...source.matchAll(/require/g)].map((match) => match.index + 1);
	assert.deepEqual(
		rows.map(({ call }) => call.column),
		columns,
	);
	for (const { call } of rows) {
		assert.equal(call.evidenceRef, `snapshot/test/run.ts#L1C${call.column}`);
		assert.equal(call.id, locationId("pkg", call.evidenceRef, "call"));
		assert.equal(call.group, "test");
	}
});

test("var initialization precedes calls through direct uses, callbacks and local function declarations", () => {
	const result = facts(`
		"use strict";
		var other = require("other"), api = require("pkg");
		function run() { api.start(); }
		const callback = () => api.stop();
		api();
		var { save: persist } = require("pkg/sub");
		persist();
	`);
	assert.deepEqual(
		result.map(({ kind, call }) => [kind, call.localName, call.exportName, call.members]),
		[
			["var", "api", "*", ["start"]],
			["var", "api", "*", ["stop"]],
			["var", "api", "*", []],
			["var", "persist", "save", []],
		],
	);
});

test("one alias preserves the distinction between a member path and a named export", () => {
	const result = facts(`
		const api = require("pkg/sub");
		const utils = api.DomUtils;
		const { I18n: localized } = api;
		const format = require("pkg").format;
		class Printer {
			print() { utils.append(); localized.init(); format(); }
		}
		const second = utils;
		second.append();
		api.run();
	`);
	assert.deepEqual(
		result.map(({ kind, call }) => [kind, call.localName, call.exportName, call.members]),
		[
			["alias", "utils", "*", ["DomUtils", "append"]],
			["alias", "localized", "I18n", ["init"]],
			["alias", "format", "*", ["format"]],
		],
	);
});

test("shadowing, a different file, invalid syntax and declarations never prove a binding", () => {
	assert.deepEqual(facts('function f(require) { require("pkg").run(); }'), []);
	assert.deepEqual(
		facts('var api = require("pkg"); function f(api) { api.run() } { let api = mock; api.run(); }'),
		[],
	);
	assert.deepEqual(facts('var api = require("pkg");', "a.ts", [{ file: "b.ts", source: "api.run();" }]), []);
	assert.deepEqual(facts('require("pkg").run(); const = ;'), []);
	assert.deepEqual(facts('require("pkg").run();', "types.d.ts"), []);
	assert.equal(facts('var api = require("pkg"); function f(api) { api = fake; } api.run();').length, 1);
});

test("reject conditional initialization, earlier invocation, redeclaration and unknown binding paths", () => {
	for (const source of [
		'api(); var api = require("pkg");',
		'if (condition) { var api = require("pkg"); } api.run();',
		'if (condition) var api = require("pkg"); api.run();',
		'while (next()) { var api = require("pkg"); api.run(); }',
		'run(); var api = require("pkg"); function run() { api.run(); }',
		'function run() { api.run(); } run(); var api = require("pkg");',
		'forward(run); var api = require("pkg"); function run() { api.run(); }',
		'const { [run()]: x } = config; var api = require("pkg"); function run() { api.run(); }',
		'var { [run()]: x, api } = require("pkg"); function run() { api.start(); }',
		'var { x = run(), api } = require("pkg"); function run() { api.start(); }',
		'boot(); var api = require("pkg"); function boot() { run() } function run() { api.run() }',
		'const f = () => api.run(); f(); var api = require("pkg");',
		'var api = require("pkg"); var api = mock; api.run();',
		'var api = require("pkg"); api[key]();',
		'const api = require("pkg"); const { run = mock } = api; run();',
		'const api = require("pkg"); const { ...others } = api; others.run();',
		'const api = require("pkg"); const { [name]: fn } = api; fn();',
		"var api = require(other); api.run();",
		'require("pkg-other").run();',
		'require("pkg").create;',
	])
		assert.deepEqual(facts(source), [], source);
});

test("all writes, including destructuring, closures, aliases and replacements, invalidate the module", () => {
	for (const replacement of [
		"api = fake",
		"api ||= mock",
		"api++",
		"delete api.run",
		"api[method] = fake",
		"for (api of list) {}",
		"({ api } = result)",
		"({ api = other } = result)",
		"({ run: api } = result)",
		"[api] = list",
		"[api = other] = list",
		"({ run: api.run } = result)",
		"function replace() { api = fake; }",
		"const other = api; other.run = fake",
		"let other = api; other.run = fake",
		"let other; other = api; other.run = fake",
		"const first = api; const second = first; second.run = fake",
		'require("pkg").run = fake',
		"Object.assign(api, mock)",
		"sinon.stub(api, 'run')",
		'jest.mock("pkg")',
		"require = replacement",
		"eval('api = fake')",
	]) {
		const source = `var api = require("pkg"); api.run(); ${replacement};`;
		assert.deepEqual(facts(source), [], replacement);
	}
	assert.deepEqual(facts('api = replacement; var api = require("pkg"); api.run();'), []);
	assert.deepEqual(facts('var api = require("pkg"), other = api; other.run = fake; api.run();'), []);
});

test("references, forwarding, construction, JSX and call results never become extra calls", () => {
	const rows = facts(
		`
		var Api = require("pkg");
		consume(Api, Api.run);
		new Api.Client();
		const view = <Api.View />;
		Api.template\`text\`;
		Api.create().run();
	`,
		"app.tsx",
	);
	assert.deepEqual(
		rows.map(({ call }) => call.members),
		[["create"]],
	);
});
