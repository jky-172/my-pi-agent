// Use old, public evidence and synthetic answers. No prediction or label files are needed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { direct, projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import type { Prediction } from "../scripts/npm-p0/week3/score.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { evidenceSummary } from "../scripts/npm-p0/week3-explain/summary.ts";
import { proposalResult } from "../scripts/npm-p0/week3-live/proposal.ts";
import { type RepairChoice, verifyRank } from "../scripts/npm-p0/week3-repair/ranking.ts";

const [js, , , python] = staticBatch("verify");
const logs = receipts(js.task).map((r) => projectLog(js.task, r));
const prompt: RepairChoice = {
	ids: [1, 2, 4],
	find_call_usage: [],
	decision: "risk",
	check: "none",
	cause: "package_entry",
	file: "",
	line: 0,
	signature: "",
	explanation: "forged text",
};
const base: Prediction = {
	caseId: js.info.caseId,
	group: "C",
	status: "completed",
	ms: 10,
	microCny: 0,
	...verifyRank(js, proposalResult(js, null), prompt),
};
const fault: Prediction = {
	...base,
	group: "E",
	...verifyRank(
		js,
		proposalResult(js, null),
		{
			...prompt,
			decision: "regression",
			check: "load",
			file: "index.js",
			line: 9,
			signature: direct(logs, js.task.plan.sources).signatures[0],
		},
		logs,
	),
};

test("separates an observed load failure from an unexecuted static candidate without reading model prose", () => {
	const before = structuredClone(fault);
	const row = {
		...fault,
		get explanation() {
			throw new Error("unexpected prose access");
		},
	};
	const summary = evidenceSummary(js, row, logs);
	assert.equal(summary.source, "host");
	assert.equal(summary.status, "supported");
	assert.match(
		summary.text,
		/load.*原锁两次通过.*目标锁两次失败.*index.js:9.*default_unavailable.*index.js:222 仍是静态候选/,
	);
	assert.match(summary.text, /不能据此确认调用已执行或升级整体安全/);
	assert.deepEqual(fault, before);
	const staticText = evidenceSummary(js, base).text;
	assert.match(staticText, /静态分析.*index.js:9.*default_unavailable/);
	assert.doesNotMatch(staticText, /load|目标锁两次|forged/);
});

test("abstentions, malformed responses and missing or mismatched claims never gain conclusions", () => {
	const unknown: Prediction = { ...fault, decision: "unknown", claims: [], reason: "abstain" };
	assert.equal(evidenceSummary(js, unknown, logs).status, "abstained");
	for (const row of [
		{ ...unknown, reason: "unsupported_diagnostic" },
		{ ...fault, claims: [] },
		{ ...fault, sites: [] },
		{ ...fault, status: "failed" as const },
		{ ...fault, claims: [{ ...fault.claims[0], check: "wrong" }] },
	]) {
		const result = evidenceSummary(js, row, logs);
		assert.equal(result.status, "rejected");
		assert.doesNotMatch(result.text, /回归|index.js/);
	}
	assert.equal(evidenceSummary(js, fault, logs.slice(1)).status, "rejected");
	assert.equal(evidenceSummary(python, fault, logs).status, "rejected");
});

test("passing typechecks name only the linked static call and bound the scope", () => {
	const check = receipts(python.task).map((r) => projectLog(python.task, r));
	const row: Prediction = {
		...base,
		group: "E",
		caseId: python.info.caseId,
		...verifyRank(
			python,
			proposalResult(python, null),
			{
				...prompt,
				ids: [2, 13, 53],
				decision: "passed",
				cause: "insufficient",
				check: "typecheck",
			},
			check,
		),
	};
	const result = evidenceSummary(python, row, check);
	assert.equal(result.status, "supported");
	assert.match(result.text, /typecheck.*各两次检查均通过.*src\/find-graalpy.ts:104.*不能据此确认调用已执行/);
});
