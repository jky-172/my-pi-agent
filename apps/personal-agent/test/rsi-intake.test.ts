// Candidate triage never assigns verified labels, even for seemingly obvious call sites.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hints } from "../scripts/rsi/validation/hints.ts";

function inspect(source: string, file = "main.cjs") {
	return hints({ name: "reader", files: [{ file, source }] });
}
test("triage distinguishes calls, loads, and non-call references", () => {
	const load = 'const {read: parse} = require("reader");\n';
	assert.equal(inspect(`${load}parse(buf);`).hint, "positive");
	assert.equal(inspect(load).hint, "negative");
	assert.equal(inspect(`${load}register(parse);`).hint, "boundary");
	assert.equal(inspect(`${load}function f(parse){return parse(buf)}`).hint, "boundary");
	assert.equal(inspect(`${load}new parse(buf);`).hint, "boundary");
	assert.equal(inspect('import {read} from "reader"; read();', "main.ts").evidence[0].mode, "import");
});
test("triage separates non-target imports, comments, test code and file gaps", () => {
	assert.equal(inspect('require("reader-other");').hint, "unassigned");
	assert.equal(inspect('// const a = require("reader"); a();').hint, "unassigned");
	assert.equal(inspect('require("reader");', "__tests__/x.js").hint, "unassigned");
	assert.equal(inspect(`require("reader");${" ".repeat(500000)}`).gaps, 1);
});
