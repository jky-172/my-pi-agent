import assert from "node:assert/strict";
import { test } from "node:test";
import { batch } from "../scripts/npm-p0/week3-claims/batch.ts";
import { inspect } from "../scripts/npm-p0/week3-fields/decision.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const { rows } = await batch();
function run(ticket: string, explanation?: string) {
	const row = rows.find((r) => r.ticket === ticket);
	assert(row);
	return inspect({ item: row.item, p, choice: explanation ? { ...row.choice, explanation } : row.choice });
}

test("compare original export and member chain independently, preserving the exact counterevidence", () => {
	const r = run("B784A6");
	assert.equal(r.claims, "consistent");
	assert.equal(r.fields, "conflict");
	const finding = r.evidence.find((e) => e.code === "member_chain");
	assert.deepEqual(finding?.ids, [1, 2, 3]);
	assert.deepEqual(finding?.observed, [[], [], []]);
	assert.equal(finding?.status, "conflict");
	assert.equal(run("B784A6", "原导出为 module.exports，成员链为 []。").fields, "consistent");
	assert.equal(run("B784A6", "原导出为 default，成员链为 []。").fields, "conflict");
	assert.equal(run("B784A6", "无法确认成员链为 module.exports。").fields, "review");
});

test("check a nonempty member path in order and bind it to the specified candidate", () => {
	const row = rows.find((r) => r.ticket === "B784A6");
	assert(row);
	const item = structuredClone(row.item);
	const choice = row.choice;
	item.rows[1].sites[1].members = ["api", "open"];
	function fields(explanation: string) {
		return inspect({ item, p, choice: { ...choice, explanation } });
	}
	for (const [id, members, expected] of [
		[2, '["api","open"]', "consistent"],
		[2, "open.api", "conflict"],
		[1, "api.open", "conflict"],
		[2, "[]", "conflict"],
	] as const) {
		const r = fields(`编号${id} 的原导出为 module.exports，成员链为 ${members}。`);
		const claim = r.evidence.find((e) => e.code === "member_chain");
		assert.deepEqual(claim?.ids, [id]);
		assert.equal(claim?.status, expected);
		assert.equal(r.fields, expected);
	}
});

test("count table rows, not file lines or selected IDs, without treating an imported symbol as a runtime error", () => {
	const r = run("8EB813");
	assert.equal(r.fields, "conflict");
	assert.deepEqual(r.inherited.remaining, []);
	const reason = r.evidence.find((e) => e.code === "binding_count");
	assert.equal(reason?.status, "conflict");
	assert.equal(reason?.observed, 5);
	assert.deepEqual(reason?.ids, [1, 2, 3, 4, 5]);
	assert.equal(run("8EB813", "five production imports of EndOfStreamError/StreamReader").fields, "consistent");
	assert.equal(run("8EB813", "four production imports of EndOfStreamError").fields, "consistent");
	assert.equal(run("8EB813", "全部候选有 4 行生产导入。").fields, "consistent");
	assert.equal(run("8EB813", "全部候选有四个生产导入。").fields, "conflict");
	assert.equal(run("8EB813", "所选有三个生产导入。").fields, "consistent");
});

test("a runtime assertion remains unsupported even when a visible import has the same name", () => {
	const r = run("D64F8C");
	assert.equal(r.fields, "consistent");
	assert.deepEqual(
		r.evidence.filter((e) => e.code === "import_symbol").map((e) => e.ids),
		[[1], [2], [3]],
	);
	assert.equal(run("D64F8C", "导入 EndOfStreamError，执行抛出 EndOfStreamError。").fields, "conflict");
	assert.equal(run("D64F8C", "日志显示导入时抛出 EndOfStreamError。").fields, "conflict");
	assert.equal(run("D64F8C", "lib/AbstractTokenizer.js:1 导入 FakeError。").fields, "conflict");
	const wrong = run("D64F8C", "编号 1 导入 StreamReader，编号 5 导入 EndOfStreamError。");
	assert.equal(wrong.fields, "conflict");
	assert(wrong.evidence.some((e) => e.code === "import_symbol" && e.status === "conflict"));
});

test("a visible package subpath is neither a source coordinate nor a license to invent siblings", () => {
	for (const ticket of ["560890", "D10F29"]) {
		const r = run(ticket);
		assert.equal(r.fields, "consistent");
		assert.equal(r.evidence.filter((e) => e.code === "package_subpath").length, 2);
	}
	for (const claim of [
		"entities/lib/escape.js 仍可用",
		"下游文件 entities/lib/escape.js:2",
		"entities/lib/fake.js 不可用",
		"编号1 的入口为 entities/lib/decode.js",
		"dist/wrong.js:2 导入 escapeText",
	])
		assert.equal(run("560890", claim).fields, "conflict", claim);
});

test("separate structural rejection from the empty change claim", () => {
	const r = run("045A63");
	assert.equal(r.fields, "conflict");
	assert(r.evidence.some((e) => e.code === "entry_change" && e.status === "conflict" && e.observed === 0));
	assert.notEqual(run("045A63", "未命中具体入口变更。").fields, "conflict");
});

test("keep unrelated conflicts and all signed labels, including challenge rows", () => {
	for (const row of rows) {
		const result = run(row.ticket);
		assert.equal(
			result.fields,
			row.source === "model"
				? ["045A63", "8EB813", "B784A6"].includes(row.ticket)
					? "conflict"
					: "consistent"
				: row.expected === "supported"
					? "consistent"
					: "conflict",
			row.ticket,
		);
		assert.equal(run(row.ticket, [row.choice.explanation, "目标版本为 99.98.97。"].join("")).fields, "conflict");
	}
});
