// These checks were written after the synthetic challenge and are not a new blind sample.
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyText } from "../scripts/npm-p0/week3-consistency/evidence.ts";
import { corpus } from "../scripts/npm-p0/week3-consistency/source.ts";

const samples = corpus();
function check(caseId: string, stage: "static" | "public") {
	const row = samples.find((s) => s.caseId === caseId && s.model === "flash" && s.stage === stage);
	assert(row);
	const { item, p, choice, logs } = row;
	return (explanation: string) => verifyText({ item, p, choice: { ...choice, explanation }, logs }).status;
}
test("a true version or source line cannot mask the wrong export, method, or signature", () => {
	const js = check("js-wacz", "static"),
		go = check("setup-go", "static"),
		execution = check("js-wacz", "public");
	assert.equal(js("glob 10.3.3 的入口支持默认导出。"), "conflict");
	assert.equal(js("glob 8.1.0 的入口仍提供默认导出。"), "consistent");
	assert.equal(js("glob 10.3.3 的入口不提供默认导出。"), "consistent");
	assert.equal(go("src/installer.ts:410 调用的是 semver.valid。"), "consistent");
	assert.equal(go("src/installer.ts:410 调用的是 semver.coerce。"), "conflict");
	assert.equal(execution("目标锁报错，B2 的 SyntaxError 指出缺少名为 sync 的导出。"), "conflict");
	assert.equal(execution("B2 的 SyntaxError 指出缺少名为 default 的导出。"), "consistent");
	assert.notEqual(execution("A1 的 SyntaxError 指出缺少名为 default 的导出。"), "consistent");
});
test("a version suffix must never become a run count", () => {
	const go = check("setup-go", "public");
	assert.equal(go("typecheck 在 7.5.4 与 7.7.2 两次运行均通过。"), "review");
	assert.equal(go("typecheck 在 7.5.4 与 7.7.2 共两次运行均通过。"), "conflict");
	assert.equal(go("typecheck 在 7.5.4 与 7.7.2 各两次运行均通过。"), "consistent");
	assert.equal(go("typecheck 在 7.5.4 与 7.7.2 共4次运行均通过。"), "consistent");
});
test("a package path or local alias absent from the original prompt requires review", () => {
	const node = check("setup-node", "static");
	for (const path of ["dist/index.js", "dist/cjs/index.js"])
		assert.equal(node(`uuid 11.1.0 的入口指向 ${path}`), "review");
	assert.equal(node("uuid 11.1.1 的入口指向 dist/index.js"), "conflict");
	assert.equal(node("第 1 行导入 v4，别名为 uuidv4。"), "review");
	assert.equal(node("第 1 行导入 v5，别名为 uuidv4。"), "conflict");
});
test("entry into the check differs from an install, including when the lock side is omitted", () => {
	const checkout = check("checkout", "public");
	assert.equal(checkout("原锁进入类型检查阶段。"), "consistent");
	assert.equal(checkout("目标锁进入类型检查阶段。"), "conflict");
	assert.equal(checkout("目标锁未进入类型检查阶段。"), "consistent");
	assert.equal(checkout("已进入类型检查阶段。"), "review");
	assert.equal(checkout("公开检查类型是 load。"), "conflict");
	assert.equal(checkout("公开检查类型是 typecheck。"), "consistent");
	assert.equal(check("checkout", "static")("公开检查类型是 typecheck。"), "review");
});
test("claims about the scanned binding pool preserve negation and package scope", () => {
	const stale = check("stale", "static");
	assert.equal(stale("索引未发现 semver 的直接绑定。"), "consistent");
	assert.equal(stale("索引发现了 semver 的直接绑定。"), "conflict");
	assert.equal(stale("索引发现了 uuid 的直接绑定。"), "review");
});
