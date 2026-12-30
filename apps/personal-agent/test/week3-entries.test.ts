import assert from "node:assert/strict";
import { test } from "node:test";
import { batch } from "../scripts/npm-p0/week3-context/batch.ts";
import { validate } from "../scripts/npm-p0/week3-entries/decision.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const { rows } = await batch();
function input(ticket: string, explanation?: string) {
	const row = rows.find((r) => r.ticket === ticket);
	assert(row);
	return { p, item: row.item, choice: explanation ? { ...row.choice, explanation } : row.choice };
}
function run(ticket: string, quote?: string) {
	return validate(input(ticket, quote));
}
test("distinguish an exact JS package entry from a filename or unrelated package", () => {
	const r = run("1BFC58");
	assert.equal(r.entries, "consistent");
	assert.deepEqual(
		r.notes.map((n) => n.observed),
		[["ipaddr.js"]],
	);
	for (const q of [
		"入口 ipaddr.js:24 导入",
		"入口 invented.js 的变更列表为空",
		"源码文件 ipaddr.js 第24行",
		"入口 ipaddr.js 的变更列表为空，目标版本为 99.98.97",
	])
		assert.equal(run("1BFC58", q).entries, "conflict", q);
});
test("only a complete noun list inherits negation", () => {
	const r = run("503D33");
	assert.equal(r.entries, "consistent");
	assert.deepEqual(r.inherited.remaining, []);
	assert.equal(run("503D33", "缺少具体入口变更及已核实的发布说明").entries, "consistent");
	assert.equal(run("503D33", "缺少运行日志，但已核实发布说明显示变更。").entries, "conflict");
	assert.equal(run("503D33", "缺少运行日志与具体入口变更，目标版本为 99.98.97。").entries, "conflict");
	const ctx = structuredClone(input("503D33"));
	ctx.item.details.api[0].changes.push({ kind: "default_unavailable", exportName: "default" });
	assert.equal(validate(ctx).entries, "conflict");
});
test("require English call claims to match kind, group, selection and exact member", () => {
	const r = run("7B2E5A");
	assert.equal(r.entries, "consistent");
	assert.deepEqual(r.notes[0].ids, [2, 4, 6, 8]);
	assert.deepEqual(run("7B2E5A", "selected production fromUrl call sites").notes[0].ids, [2, 4]);
	for (const q of ["test fromUrl call sites", "production fromURL call sites", "production invented call sites"])
		assert.equal(run("7B2E5A", q).entries, "conflict", q);
	assert.equal(run("1BFC58", "production isValid call sites").entries, "conflict");
	assert.notEqual(run("7B2E5A", "No production fromUrl call sites").entries, "consistent");
	assert.equal(run("7B2E5A", "production fromUrl call sites，目标版本为 99.98.97。").entries, "conflict");
});
test("the entry name and mode are not a change record", () => {
	const r = run("107C3F");
	assert.equal(r.entries, "conflict");
	assert.deepEqual(
		r.notes.map((n) => [n.code, n.status, n.observed]),
		[["named_entry_change", "conflict", []]],
	);
	assert.equal(run("107C3F", "入口 path-key 已变更").entries, "conflict");
	assert.equal(run("107C3F", "入口 path-key 的 require 变更列表为空").entries, "consistent");
	assert.notEqual(run("107C3F", "可能存在入口 path-key 的 require 方式变更").entries, "consistent");
	const ctx = structuredClone(input("107C3F", "记录列出了入口 path-key 的 require 变更"));
	ctx.item.details.api[0].changes.push({ kind: "subpath_unavailable", exportName: null });
	assert.equal(validate(ctx).entries, "consistent");
	ctx.choice.explanation = "记录列出了入口 path-key 的 import 变更";
	assert.equal(validate(ctx).entries, "conflict");
});
test("other votes and the ambiguous risk remain separate from the four targeted corrections", () => {
	for (const { ticket } of rows) {
		const r = run(ticket);
		if (["107C3F", "1BFC58", "503D33", "7B2E5A"].includes(ticket)) assert.notEqual(r.entries, r.context, ticket);
		else assert.equal(r.entries, r.context, ticket);
	}
});
