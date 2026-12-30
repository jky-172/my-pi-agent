import assert from "node:assert/strict";
import { test } from "node:test";
import { assess } from "../scripts/npm-p0/week3-claims/decision.ts";
import { batch } from "../scripts/npm-p0/week3-transfer/batch.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const { rows } = await batch();
function sample(ticket: string, explanation?: string) {
	const row = rows.find((r) => r.ticket === ticket);
	assert(row);
	return assess({ item: row.item, p, choice: explanation ? { ...row.choice, explanation } : row.choice });
}
test("associate each action only with its own address and file", () => {
	const run = (s: string) => sample("A34C78", s).claims;
	assert.equal(run("index.js第4行的导入绑定及第54行的调用点。"), "consistent");
	assert.equal(run("index.js第4行的调用点及第54行的导入绑定。"), "conflict");
	assert.equal(run("index.js第4行的导入绑定及第55行的调用点。"), "conflict");
	assert.equal(run("index.js第4行的导入绑定及第54行的导入绑定。"), "conflict");
	assert.equal(run("index.js第4行的导入绑定及other.js第54行的调用点。"), "conflict");
});
test("treat CommonJS and module.exports as binding form, but still check individual members", () => {
	assert.equal(sample("BEA5A7").claims, "consistent");
	assert.equal(sample("284BD6").claims, "consistent");
	assert.equal(sample("E3D866", "lib/utils.js:16 call to module.exports.parse").claims, "consistent");
	assert.equal(sample("E3D866", "lib/utils.js:16 call to module.exports.stringify").claims, "conflict");
	assert.equal(sample("E3D866", "lib/utils.js:16 call to module.exports.wrong").claims, "conflict");
});
test("separate English file tokens, bind subsequent line claims and keep unknown paths blocked", () => {
	assert.equal(sample("E3D866").claims, "consistent");
	assert.equal(
		sample("E3D866", "Selected bindings in lib/utils.js line 3 import and line 16 call").claims,
		"consistent",
	);
	assert.equal(sample("E3D866", "Selected bindings in lib/utils.js line 3 import and line 9 call").claims, "conflict");
	assert.equal(sample("E3D866", "Selected bindings in lib/fake.js line 3 import").claims, "conflict");
});
test("only bounded uncertainty about absent changes can clear, preserving other contradictions", () => {
	assert.equal(sample("35D58F").claims, "consistent");
	assert.equal(sample("D18049").claims, "consistent");
	assert.equal(sample("D18049", "无检查日志，无法确认9.8.7的入口或绑定变更影响。").claims, "conflict");
	assert.equal(sample("D18049", "无法确认具体入口变更，目标版本是9.8.7。").claims, "conflict");
	assert.notEqual(sample("D18049", "无法确认具体入口变更。").claims, "consistent");
	assert.notEqual(sample("D18049", "无检查日志，无法确认入口已移除默认导出。").claims, "consistent");
});
test("all signed transfer answers are replayed including new and inherited errors", () => {
	const results = rows.map((r) => ({ ticket: r.ticket, ...sample(r.ticket) }));
	assert.equal(results.filter((r) => r.previous === "consistent").length, 7);
	assert.equal(results.filter((r) => r.scoped === "consistent").length, 6);
	assert.deepEqual(
		results.filter((r) => r.claims !== "consistent"),
		[],
	);
	for (const r of rows)
		assert.equal(sample(r.ticket, `${r.choice.explanation}目标版本是99.98.97。`).claims, "conflict");
});
