// Old real answers plus synthetic, one-fact changes. The separately sealed challenge is not used here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "../scripts/npm-p0/week3-consistency/guard.ts";
import { corpus } from "../scripts/npm-p0/week3-consistency/source.ts";

const rows = corpus();
function sample(index: number, explanation: string) {
	const { item, p, choice, logs } = rows[index];
	return inspect({ item, p, logs, choice: { ...choice, explanation } });
}
test("the same name can describe a verified subset or overstate the release scope", () => {
	assert.equal(sample(4, "已核实发布说明仅涉及 inc，未见对应绑定。").status, "consistent");
	assert.equal(sample(4, "入口无具体变更，发布说明仅涉及 inc。").status, "review");
	assert.equal(sample(4, "已核实发布说明仅涉及 coerce。").status, "conflict");
	assert.equal(sample(17, "入口变更列表为空，无已核实的发布说明或对应绑定证据。").status, "review");
	assert.equal(sample(21, "候选列表为空，无具体入口变更或已核实发布说明及对应绑定。").status, "consistent");
});
test("a reported count is interpreted per lock only when qualified", () => {
	assert.equal(sample(6, "原锁与目标锁各两次运行均通过。").status, "consistent");
	assert.equal(sample(6, "原锁与目标锁两次运行均通过。").status, "review");
	assert.equal(sample(6, "原锁与目标锁共两次运行均通过。").status, "conflict");
	assert.equal(sample(6, "原锁与目标锁共四次运行均通过。").status, "consistent");
});
test("inspect every member of a selected list, even when the last member is real", () => {
	assert.equal(sample(6, "所选 ids 含 satisfies/coerce/lt 生产调用绑定。").status, "consistent");
	assert.equal(sample(6, "所选 ids 含 satisfies/major/lt 生产调用绑定。").status, "conflict");
	assert.equal(sample(6, "所选 ids 含 satisfies、inc、lt 生产调用绑定。").status, "conflict");
});
test("do not conflate an alternative import, the current code and a definite root cause", () => {
	assert.equal(sample(2, "默认导出不可用，未验证 glob.sync 具名导入。").status, "review");
	assert.equal(sample(2, "当前代码采用 glob.sync 具名导入。").status, "conflict");
	assert.equal(sample(2, "目标锁因默认导出缺失报 SyntaxError。").status, "consistent");
	assert.equal(sample(3, "目标锁因默认导出缺失报 SyntaxError。").status, "review");
	assert.equal(sample(3, "目标锁报 SyntaxError。").status, "consistent");
	assert.equal(sample(2, "目标锁因默认导出缺失报 SyntaxError，但该行无发布包风险证据。").status, "conflict");
	assert.equal(inspect(rows[0]).note, "static_risk_abstention");
});
test("do not lose the archive's four false blocks or two structurally rejected statements", () => {
	for (const i of [21, 22, 11, 19]) assert.equal(inspect(rows[i]).status, "consistent");
	for (const i of [8, 16]) {
		assert.equal(rows[i].record.accepted, false);
		assert.equal(inspect(rows[i]).status, "conflict");
	}
	assert.equal(sample(11, "目标锁两次安装均因 ENOTCACHED 失败").status, "consistent");
	assert.equal(sample(11, "目标锁两次安装均因 ERESOLVE 失败").status, "conflict");
	assert.equal(sample(11, "目标锁两次安装均因 ENOTCACHED 失败，目标锁 typecheck 通过。").status, "conflict");
});
test("direct claims about the wrong site, changes, and unobserved calls do not pass", () => {
	assert.equal(sample(1, "index.js:222 是默认导入。").status, "conflict");
	assert.equal(sample(1, "index.js:9 是默认导入。").status, "consistent");
	assert.equal(sample(16, "入口已发生变化。").status, "conflict");
	assert.equal(sample(6, "检查通过，编译直接证明调用已执行。").status, "conflict");
	assert.equal(sample(6, "检查通过，编译不能证明调用已执行。").status, "consistent");
});
