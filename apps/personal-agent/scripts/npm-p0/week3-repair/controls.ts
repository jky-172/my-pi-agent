// Replay fixed engineering counterexamples separately from the scores of both real model batches.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { publish } from "../inputs.ts";
import { projectLog, receipts } from "../week3/diagnostics.ts";
import { type StaticCase, staticBatch } from "../week3/static.ts";
import { folder as live } from "../week3-live/ledger.ts";
import { type Choice, judge, readChoice, supplement } from "../week3-live/ranking.ts";
import { replay as original } from "../week3-live/replay.ts";
import { checkPlan, folder, shared } from "./ledger.ts";
import { queryCalls } from "./lookup.ts";
import { parseRank, rankRequest, verifyRank } from "./ranking.ts";

export const anchor = "d70770f8fe76e01f6a96bdc6d45150be272583c8b8fdca2b59bbd6b22aa525d4";

/** These constructed checks change one field or permission on fixed input. Never append them to predictions. */
export async function controls(cases: StaticCase[]) {
	checkPlan(cases, anchor);
	const previous = await original();
	const [js, , , python, node] = cases;
	const request = previous.records[4].raw.first;
	assert(request);
	assert.throws(() => supplement(node, request), /upstream_denied/);
	const resolved = queryCalls(node, request.find_call_usage);
	const rejected = JSON.parse(safeRead(live, "js-wacz-first.json")).receipt.text;
	const duplicate: Choice = JSON.parse(rejected);
	assert.throws(() => readChoice(js, rejected), /invalid_candidate/);
	const projected = { ...duplicate, check: "none" };
	assert.throws(() => parseRank(js, "first", JSON.stringify(projected)), /invalid_choice/);
	const wire = JSON.parse(JSON.stringify(rankRequest(js, shared(js), "first", []).schema));
	const oldJs = previous.results.constrained.observation?.e;
	const oldPython = previous.records[3].raw.explain;
	assert(oldJs && oldPython);
	function field(item: StaticCase, answer: Choice) {
		const { caseId, publicCheck } = item.info;
		const p = shared(item);
		const logs = receipts(item.task).map((r) => projectLog(item.task, r));
		const before = judge(item, p, answer, logs);
		const parse = (check: string) => parseRank(item, "explain", JSON.stringify({ ...answer, check }));
		const after = verifyRank(item, p, parse(publicCheck), logs);
		const wrong = verifyRank(item, p, parse(publicCheck === "load" ? "typecheck" : "load"), logs);
		assert.equal(before.decision, "unknown");
		assert.equal(wrong.decision, "unknown");
		assert.equal(after.decision, answer.decision);
		return {
			caseId,
			originalCause: answer.cause,
			originalDecision: answer.decision,
			oldAccepted: before.decision,
			explicitCheck: publicCheck,
			withConstructedCheck: after.decision,
			wrongCheck: wrong.decision,
		};
	}
	const evidence = {
		kind: "offline_engineering_controls",
		notes: [
			"不调用模型，不计入任一批次的成绩。权限测试复用相同查询。行约束只改变模型能选择的编号，旧重复行仍拒绝，不补写位置。",
			"字段测试在旧答上人工构造一对正确及错误的 check 值，核查宿主行为。正确值来自公开检查，不能算模型判断。JS 原答来自旧追加对照，Python 来自主批次。",
		],
		permission: {
			caseId: node.info.caseId,
			selectors: request.find_call_usage,
			before: previous.findings.node,
			after: resolved,
		},
		line: {
			caseId: js.info.caseId,
			invalid: duplicate.ids,
			oldAccepted: false,
			newAccepted: false,
			constrained: wire.json_schema.schema.properties.ids,
		},
		diagnosis: [field(js, oldJs), field(python, oldPython)],
	};
	return { evidence, previous };
}
if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["archive"]);
	const { evidence } = await controls(staticBatch("verify"));
	publish(folder, "engineering.json", evidence);
	console.log(evidence);
}
