// Post-hoc counterexamples are development inputs, not independent performance estimates.
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { refine } from "../scripts/npm-p0/week3-explain/refine.ts";
import { folder, shared } from "../scripts/npm-p0/week3-repair/ledger.ts";
import { parseRank } from "../scripts/npm-p0/week3-repair/ranking.ts";
import { safeRead } from "../src/tools/project.ts";

const [js, go, checkout, , node, stale] = staticBatch("verify").map((item) => {
	const p = shared(item);
	const logs = receipts(item.task).map((r) => projectLog(item.task, r));
	const choice = parseRank(
		item,
		"explain",
		JSON.parse(safeRead(folder, `${item.info.caseId}-explain.json`)).receipt.text,
	);
	return (explanation: string) => refine(item, p, { ...choice, explanation }, logs);
});
test("compound negatives do not assert a release change or clear a conflicting version", () => {
	assert.equal(stale("候选列表为空，无入口变更或已核实发布说明。").status, "consistent");
	assert.equal(go("无具体入口变更或已核实发布说明及对应绑定").status, "review");
	assert.equal(go("无具体入口变更或已核实发布说明").status, "conflict");
	assert.equal(stale("原锁 1.2.3，无入口变更或已核实发布说明").status, "conflict");
});
test("installation errors require the specified side and matching code on both runs", () => {
	assert.equal(checkout("目标锁 28.2.0 两次安装均因 ENOTCACHED 失败").status, "consistent");
	assert.equal(checkout("原锁安装因 ENOTCACHED 失败").status, "conflict");
	assert.equal(checkout("目标锁安装因 ERESOLVE 失败").status, "conflict");
	assert.equal(checkout("目标锁两次 typecheck 失败").status, "conflict");
});
test("package, export, call and selected ID must match together", () => {
	assert.equal(node("候选中包含对 uuid v4 的生产调用（id 2），不排除其他未运行检查的风险").status, "consistent");
	for (const text of ["uuid v5 的生产调用（id 2）", "uuid v4 的生产调用（id 1）", "semver v4 的调用（id 2）"])
		assert.equal(node(text).status, "conflict");
});
test("new entry paraphrases and unverified imports stay distinct from verified statements", () => {
	assert.equal(node("入口 uuid 以 require 模式列入变更").status, "conflict");
	assert.equal(checkout("入口出现在具体入口变更中").status, "conflict");
	assert.equal(node("入口变更列表为空，入口未列入变更").status, "consistent");
	assert.equal(js("目标锁 10.3.3，未验证 glob.sync 具名导入的运行时行为").status, "review");
	assert.equal(js("目标锁 10.3.3，所有 API 仍然有效").status, "conflict");
	assert.equal(js("该行无发布包风险证据").status, "conflict");
});
