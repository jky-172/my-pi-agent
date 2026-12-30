// These are post-hoc development regressions on the original evidence, not independent test cases.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Context } from "../scripts/npm-p0/week3-consistency/guard.ts";
import { corpus } from "../scripts/npm-p0/week3-consistency/source.ts";
import { decide } from "../scripts/npm-p0/week3-scope/decision.ts";

const rows = corpus();
function sample(index: number, explanation?: string): Context {
	const { item, p, logs, choice } = rows[index];
	return { item, p, logs, choice: explanation ? { ...choice, explanation } : choice };
}
test("a disclaimer about an alternative requires the real default import and member call", () => {
	const ctx = sample(2);
	const answer = decide(ctx);
	assert.equal(answer.baseline, "review");
	assert.equal(answer.status, "consistent");
	assert.equal(answer.notices[0].code, "unverified_named_import");
	assert.equal(decide({ ...ctx, choice: { ...ctx.choice, ids: [1] } }).status, "review");
	assert.equal(decide(sample(2, "当前代码采用 glob.sync 具名导入。")).status, "conflict");
	assert.equal(
		decide(sample(2, "当前代码采用 glob.sync 具名导入，未验证 glob.sync 具名导入的运行时行为。")).status,
		"conflict",
	);
	assert.equal(decide(sample(2, "未验证 glob.sync 具名导入的运行时行为。")).status, "review");
});
test("possible scope is resolved only for a visible proposal and a bounded conclusion", () => {
	for (const index of [5, 7, 13, 15]) {
		const result = decide(sample(index));
		assert.equal(result.status, "consistent");
		assert.equal(result.notices[0].code, "release_scope");
	}
	for (const claim of [
		"全部发布说明仅涉及 inc",
		"发布说明仅涉及 inc 和 valid",
		"发布说明仅涉及 inc 而项目绑定使用 satisfies/fake/compare 等无对应成员",
		"发布说明仅涉及 major",
		"发布说明仅涉及 inc，别名为 foo",
	]) {
		assert.notEqual(decide(sample(5, `${claim}，无日志，证据不足。`)).status, "consistent");
	}
	assert.equal(decide(sample(5, "入口无具体变更，发布说明仅涉及 inc。")).status, "review");
	assert.equal(decide(sample(5, "已核实发布说明仅涉及 coerce，证据不足。")).status, "conflict");
});
test("no corresponding change differs from no indexed binding", () => {
	assert.equal(decide(sample(17)).status, "consistent");
	assert.equal(decide(sample(17, "入口无具体变更，索引未找到 uuid 的直接绑定。")).status, "conflict");
	assert.equal(decide(sample(17, "无已核实的发布说明或对应绑定证据。")).status, "review");
});
test("verify both versions and both repetitions, and never reinterpret an explicit total", () => {
	const ctx = sample(6);
	assert(ctx.logs);
	assert.equal(decide(ctx).status, "consistent");
	assert.notEqual(decide({ ...ctx, logs: ctx.logs.slice(1) }).status, "consistent");
	assert.notEqual(
		decide({ ...ctx, logs: ctx.logs.map((l, i) => (i ? l : { ...l, version: "other" })) }).status,
		"consistent",
	);
	for (const qualifier of ["合计", "共", "总共"]) {
		assert.equal(decide(sample(6, ctx.choice.explanation.replace("两次", `${qualifier}两次`))).status, "conflict");
	}
	assert.equal(decide(sample(6, "原锁与目标锁两次运行均通过。")).status, "review");
});
test("a repeated diagnostic and a matching import support the observation, not an exclusive cause", () => {
	const ctx = sample(3);
	assert(ctx.logs);
	assert.equal(decide(ctx).status, "consistent");
	assert.notEqual(decide({ ...ctx, logs: ctx.logs.filter((l) => l.label !== "B2") }).status, "consistent");
	assert.notEqual(
		decide({ ...ctx, logs: ctx.logs.map((l) => ({ ...l, text: l.text.replace("index.js:9", "index.js:90") })) })
			.status,
		"consistent",
	);
	assert.notEqual(decide({ ...ctx, choice: { ...ctx.choice, line: 222 } }).status, "consistent");
	assert.equal(decide(sample(3, "目标锁因默认导出缺失报 SyntaxError。")).status, "review");
	assert.equal(decide(sample(3, `${ctx.choice.explanation}已证明唯一根因是默认导出缺失。`)).status, "review");
});
test("independent contradictory clauses always take precedence over caveats", () => {
	for (const i of [2, 3, 5, 6, 7, 13, 15, 17]) {
		const changed = decide(sample(i, `${rows[i].choice.explanation}目标版本为 99.98.97。`));
		assert.equal(changed.status, "conflict");
	}
	for (const i of [8, 16]) assert.equal(decide(sample(i)).status, "conflict");
});
