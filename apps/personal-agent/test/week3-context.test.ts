import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate } from "../scripts/npm-p0/week3-context/decision.ts";
import { batch } from "../scripts/npm-p0/week3-fields/batch.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const { rows } = await batch();
function run(ticket: string, explanation?: string) {
	const row = rows.find((r) => r.ticket === ticket);
	assert(row);
	return evaluate({ item: row.item, p, choice: explanation ? { ...row.choice, explanation } : row.choice });
}
test("distinguish a list of selected references from the full pool and from import totals", () => {
	const r = run("B8189D");
	assert.equal(r.fields, "conflict");
	assert.equal(r.context, "consistent");
	assert.deepEqual(
		r.evidence.map((e) => e.observed),
		[3],
	);
	for (const [claim, status] of [
		["全部候选共有三个生产绑定", "conflict"],
		["所选位置中，生产绑定数量为3", "consistent"],
		["所选位置中，全部候选共4个生产绑定", "consistent"],
		["列出四个生产绑定的引用", "conflict"],
		["全部候选共1个生产导入绑定", "consistent"],
	] as const)
		assert.equal(run("B8189D", claim).context, status, claim);
});
test("postposed numbers are checked even if the disposition did not change", () => {
	const miss = run("673EE9");
	assert.equal(miss.fields, "consistent");
	assert.equal(miss.context, "conflict");
	assert(miss.evidence.some((e) => e.code === "binding_count" && e.observed === 1 && e.status === "conflict"));
	assert(
		run("1BFB6F").evidence.some((e) => e.code === "binding_count" && e.observed === 1 && e.status === "consistent"),
	);
	for (const claim of [
		"生产导入绑定总数为两处",
		"导入数量为 2",
		"production imports total two",
		"生产导入绑定共 2 个",
	])
		assert.equal(run("673EE9", claim).context, "conflict", claim);
	assert.equal(run("673EE9", "生产导入绑定共 1 个").context, "consistent");
	assert.equal(run("673EE9", "可能生产导入绑定总数为2").context, "review");
});
test("each member belongs to the preceding subject and ordered lists stay together", () => {
	const r = run("31AE3F");
	assert.deepEqual(
		r.evidence.filter((e) => e.status === "conflict").map((e) => e.code),
		["binding_count"],
	);
	assert.deepEqual(
		r.evidence.filter((e) => e.code === "member_chain").map((e) => e.observed),
		[[[]], [["Cookie"]], [["CookieJar"]]],
	);
	const valid = "id 2 的成员链为 [Cookie]、id 3 的成员链为 [CookieJar]";
	assert.equal(run("31AE3F", valid).context, "consistent");
	assert.equal(run("31AE3F", valid.replace("[Cookie]", "[CookieJar]")).context, "conflict");
	assert.equal(run("31AE3F", "ids 1/2/3 的原导出均为 module.exports").context, "consistent");
});
test("anchor unsupported change claims to the empty change list, not to an uncertainty disclaimer", () => {
	const r = run("3D54FE");
	assert.equal(r.context, "conflict");
	assert.deepEqual(r.inherited.remaining, []);
	assert.deepEqual(
		r.evidence.filter((e) => e.status === "conflict").map((e) => [e.code, e.observed]),
		[["entry_change_record", 0]],
	);
	assert.notEqual(run("3D54FE", "无发布证据，无法核实具体绑定影响。").context, "conflict");
	assert.notEqual(run("3D54FE", "不存在具体入口变更。").context, "conflict");
	assert.equal(run("3D54FE", "无法核实具体绑定影响，目标版本为 99.98.97。").context, "conflict");
	assert.equal(run("3D54FE", "存在 require 模式的具体入口变更。").context, "conflict");
});
test("preserve the signed outcomes including the edited controls, with no hidden review on the corrected count", () => {
	for (const row of rows) {
		const expected =
			row.source === "control"
				? row.expected === "conflict"
				: ["31AE3F", "3D54FE", "673EE9", "77FC2A", "B894C4"].includes(row.ticket);
		const result = run(row.ticket);
		assert.equal(result.context, expected ? "conflict" : "consistent", row.ticket);
	}
	assert.deepEqual(run("B894C4").inherited.remaining, []);
});
