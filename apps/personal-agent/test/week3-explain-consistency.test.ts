// Historic development receipts and counterfactual wording only. No fresh predictions or labels.
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { checkExplanation } from "../scripts/npm-p0/week3-explain/consistency.ts";
import { folder, shared } from "../scripts/npm-p0/week3-repair/ledger.ts";
import { parseRank } from "../scripts/npm-p0/week3-repair/ranking.ts";
import { safeRead } from "../src/tools/project.ts";

const cases = staticBatch("verify").map((item) => {
	const p = shared(item);
	const logs = receipts(item.task).map((r) => projectLog(item.task, r));
	const answer = (stage: "explain" | "control") => {
		const entry = JSON.parse(safeRead(folder, `${item.info.caseId}-${stage}.json`));
		return parseRank(item, stage === "explain" ? stage : "rerank", entry.receipt.text);
	};
	const explain = answer("explain");
	const control = answer("control");
	return {
		public: (explanation = explain.explanation) => checkExplanation(item, p, { ...explain, explanation }, logs),
		static: (explanation = control.explanation) => checkExplanation(item, p, { ...control, explanation }),
	};
});
const [js, go, checkout, python, node, stale] = cases;

function conflict(result: ReturnType<typeof checkExplanation>, code: string) {
	assert.equal(result.status, "conflict", JSON.stringify(result));
	assert(
		result.issues.some((issue) => issue.code === code && issue.quote.length > 0),
		JSON.stringify(result),
	);
}

test("the original JS denial and fabricated require change retain their exact offending fragments", () => {
	const contradiction = js.public();
	conflict(contradiction, "entry_risk_denied");
	assert(contradiction.issues.some((i) => i.quote.includes("该行无发布包风险证据")));
	conflict(node.static(), "entry_change_invented");
	for (const subject of [go, checkout, python, node, stale])
		assert.deepEqual(subject.public(), { status: "consistent", issues: [] });
	for (const subject of [js, go, checkout, python, stale])
		assert.deepEqual(subject.static(), { status: "consistent", issues: [] });
});

test("separate missing release or execution evidence from denial of supplied package evidence", () => {
	assert.equal(js.static("默认导出不可用，无发布说明或运行日志，不能确认实际故障。").status, "consistent");
	assert.equal(node.static("入口变更列表为空，无已核实发布说明，无法判定风险。").status, "consistent");
	conflict(js.static("入口变更列表为空"), "entry_change_denied");
	conflict(js.static("该绑定没有明确的入口风险"), "entry_risk_denied");
	conflict(js.static("目标版本仍提供默认导出"), "default_export_mismatch");
	conflict(js.static("目标版本没有移除默认导出"), "default_export_mismatch");
	assert.equal(node.static("该行没有发布包风险证据").status, "consistent");
	conflict(go.static("已核实发布说明涉及 coerce"), "release_mismatch");
	conflict(go.static("候选中存在 inc 绑定"), "binding_mismatch");
	assert.equal(go.static("已核实发布说明涉及 inc，但没有对应绑定。").status, "consistent");
	assert.equal(node.static("入口可能发生变更，仍需核对").status, "review");
	assert.equal(stale.static("证据不足").status, "review");
});

test("validate upgrade direction, concrete locations, call symbols and selector IDs", () => {
	conflict(node.static("原锁 11.1.0 与目标锁 9.0.1"), "version_mismatch");
	conflict(go.static("semver 7.8.8 存在风险"), "version_mismatch");
	conflict(js.static("changed.js 第 9 行"), "file_mismatch");
	conflict(js.static("index.js:999 导入"), "location_mismatch");
	conflict(js.static("index.js:9:99"), "location_mismatch");
	conflict(js.static("index.js 第9行调用 glob.sync"), "binding_kind");
	conflict(go.static("src/installer.ts:352 调用 semver.coerce"), "binding_mismatch");
	conflict(node.static("生产调用 v7"), "binding_mismatch");
	conflict(node.static("候选编号 9"), "selector_mismatch");
	assert.equal(go.static("src/installer.ts:352 调用 semver.satisfies").status, "consistent");
});

test("check the observed side, status, diagnostic and exit code without consulting private checks", () => {
	conflict(js.public("原锁加载失败"), "result_mismatch");
	conflict(js.public("目标锁两次均通过"), "result_mismatch");
	conflict(js.public("B1 exit 0"), "exit_mismatch");
	conflict(js.public("目标锁抛出 TypeError"), "diagnostic_mismatch");
	conflict(js.public("B2 未出现 SyntaxError"), "diagnostic_mismatch");
	assert.equal(js.public("A1 未出现 SyntaxError").status, "consistent");
	conflict(js.public("index.js:222 抛出 SyntaxError"), "diagnostic_location");
	conflict(node.public("两次加载均通过"), "check_mismatch");
	conflict(checkout.public("目标锁 typecheck 失败"), "result_mismatch");
	conflict(checkout.public("原锁安装失败"), "install_mismatch");
	conflict(node.static("typecheck 已通过"), "unobserved_run");
	assert.equal(checkout.public("目标锁安装失败，目标锁未运行 typecheck。").status, "consistent");
	assert.equal(js.public("原锁加载通过，目标锁加载失败。").status, "consistent");
	assert.equal(js.public("原锁加载通过，目标锁加载失败，第9行有发布包风险证据。").status, "consistent");
	assert.equal(js.static("第9行有发布包风险证据。").status, "review");
});

test("do not turn typechecking into runtime or complete branch coverage", () => {
	conflict(go.public("typecheck 均通过，所有分支均已验证。"), "execution_overclaim");
	conflict(node.public("检查通过，运行时已验证。"), "execution_overclaim");
	conflict(node.public("检查通过，未执行的分支也兼容。"), "execution_overclaim");
	assert.equal(node.public("检查通过，未运行分支不能视为验证通过。").status, "consistent");
	assert.equal(go.public("typecheck 通过，不代表运行时已验证。").status, "consistent");
	assert.equal(python.public("类型检查通过，不能证明所有分支均通过。").status, "consistent");
	assert.equal(go.public("检查通过，但没有验证运行时行为。").status, "consistent");
});
