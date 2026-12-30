// Exercise projections and the Pi loop without an endpoint. Synthetic replies never enter the real table.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { configuration, hash } from "../scripts/npm-p0/projects.ts";
import { digest, grants, notes, taskFor } from "../scripts/npm-p0/week3/cases.ts";
import { direct, projectLog, receipts } from "../scripts/npm-p0/week3/diagnostics.ts";
import { history } from "../scripts/npm-p0/week3/history.ts";
import { reviewInput, sharedProposal, verifyExplanation } from "../scripts/npm-p0/week3/model.ts";
import { acceptView, selectIds, verifyBudget, view } from "../scripts/npm-p0/week3/protocol.ts";
import { staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { reviewLocations, startReview } from "../src/agent/location-review.ts";
import { scriptedModel } from "../src/agent/model.ts";
import { distinctSites } from "../src/analysis/call-index.ts";
import { taskContext } from "../src/analysis/execution.ts";

const cases = staticBatch("verify");
const [js, go, , , node] = cases;
test("reject leaked answers, patches, future commits, hidden checks, phase jumps and cross-project references", () => {
	const e = { ...go.evidence, log: hash("public") };
	for (const group of ["A", "B", "C", "D", "E", "R"] as const) {
		const clean = view(group, e);
		for (const key of ["labels", "maintainerPatch", "futureCommit", "hiddenCheck", "ranked", "verdict"]) {
			assert.throws(() => acceptView(group, e, { ...clean, [key]: "private" }), /forbidden_evidence/);
		}
		assert.throws(() => acceptView(group, e, { ...clean, sha: node.info.sha }), /forbidden_evidence/);
		if (group !== "D" && group !== "E")
			assert.throws(() => acceptView(group, e, { ...clean, log: e.log }), /forbidden_evidence/);
	}
	assert.throws(() => view("D", go.evidence), /logs_not_sealed/);
	assert.throws(() => view("E", go.evidence), /logs_not_sealed/);
	assert.throws(
		() =>
			taskFor(
				"stale",
				grants.filter((g) => g.projectId !== "stale"),
			),
		/grant_revoked/,
	);
	assert.throws(() => taskFor("setup-go", []), /grant_revoked/);
});
test("one budget covers proposal, ranking, tools and explanation even on retries", () => {
	const step = { requestOutputs: [2048], tools: 2, modelMs: 75000, microCny: 1 };
	const steps = [step, step, step, step];
	assert.deepEqual(verifyBudget(steps, 4), { requests: 4, tools: 8, ms: 300000, fee: 4 });
	for (const patch of [
		{ tools: 3 },
		{ requestOutputs: [2049] },
		{ requestOutputs: [1, 1] },
		{ modelMs: 75001 },
		{ microCny: 2 },
		{ modelMs: -1 },
	]) {
		assert.throws(() => verifyBudget([...steps.slice(0, 3), { ...step, ...patch }], 4));
	}
	assert.throws(() => verifyBudget([{ ...step, microCny: 0 }], 0), /paid_run_closed/);
});
test("the original verifier shares a checked proposal with a closed-pool Pi faux review", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const registry = notes(go.task);
	const proposal = sharedProposal(
		go,
		JSON.stringify({
			reviewed: registry.map((_, i) => `r${i + 1}`),
			locations: [],
			changes: [
				{
					releaseId: registry[2].id,
					evidenceRef: "r3",
					evidenceSnippet: registry[2].body.split("\n")[5],
					changeType: "behavior",
					exportName: "inc",
					importPath: null,
				},
			],
		}),
	);
	assert.equal(proposal.result.changes[0]?.evidenceLevel, "symbol_only");
	assert.deepEqual(proposal.result.usage.imports, []);
	assert.throws(() => reviewInput(node, proposal), /proposal_scope/);
	const request = reviewInput(go, proposal);
	assert.equal(request.pool.ranked.length, 16);
	const input = {
		ownerId: "demo",
		projectId: go.info.caseId,
		projectSnapshotRef: go.info.sourceDigest,
		packageName: go.info.packageName,
		targetVersion: go.info.to,
		source: "github" as const,
	};
	const ctx = taskContext("unused", input, {
		authorize: (s) => s === input,
		allowRepository: (_, repo) => repo === go.info.upstream,
	});
	const config = configuration("faux");
	config.maxModelAttempts = 3;
	const state = startReview(ctx, "synthetic", proposal.proposal, config);
	const ids = distinctSites(request.pool.ranked)
		.slice(0, 3)
		.map((s) => s.id);
	const reply = fauxAssistantMessage(JSON.stringify({ ids }));
	const call = fauxToolCall("find_call_usage", { packageName: "semver", exportName: "valid", importPath: "semver" });
	await reviewLocations(
		request,
		state,
		ctx,
		scriptedModel([reply, fauxAssistantMessage([call], { stopReason: "toolUse" }), reply]),
		async () => {},
	);
	assert.deepEqual(state.final, ids);
	assert.equal(state.queries.length, 1);
	assert.equal(state.journal.attempts.length, 3);
	assert.equal(network.mock.callCount(), 0);
	assert.throws(() => selectIds([ids[0], ids[0], ids[1]], request.pool.ranked));
	assert.throws(() => selectIds([...ids.slice(0, 2), "foreign"], request.pool.ranked));
});
test("direct TS output preserves log order and subtracts baseline diagnostics without binding credit", () => {
	const sources = { "x.ts": "a\nb\nc\nd\ne" };
	const old = "x.ts(1,1): error TS1000: old";
	const extra = [4, 4, 2, 3, 5].map((line) => `x.ts(${line},1): error TS1234: broken`).join("\n");
	const logs = ["A1", "B1", "A2", "B2"].map((label) => ({
		label,
		exit: 1,
		version: "1",
		entry: "ok",
		error: null,
		text: label.startsWith("A") ? old : `${old}\nnode_modules/y.ts(1,1): error TS1234: dep\n${extra}`,
	}));
	const result = direct(logs, sources);
	assert.deepEqual(
		result.sites.map((s) => s.line),
		[4, 2, 3],
	);
	assert.equal(result.decision, "unknown");
	const fresh = logs.map((l) =>
		l.label.startsWith("A") ? { ...l, exit: 0, text: "" } : { ...l, exit: 2, text: extra },
	);
	assert.equal(direct(fresh, sources).decision, "regression");
	logs[3].text = "";
	assert.equal(direct(logs, sources).reason, "unstable");
});
test("E cites only the same public log, and the diagnostic is distinct from the related call", () => {
	const logs = receipts(js.task).map((r) => projectLog(js.task, r));
	const log = digest(logs);
	const diagnosis = direct(logs, js.task.plan.sources);
	assert.equal(diagnosis.decision, "regression");
	assert.deepEqual(
		diagnosis.sites.map((s) => s.line),
		[9],
	);
	const answer = {
		caseId: js.info.caseId,
		from: js.info.from,
		to: js.info.to,
		log,
		file: "index.js",
		line: 9,
		signature: diagnosis.signatures[0],
		ids: distinctSites(js.details.ranked)
			.slice(0, 3)
			.map((s) => s.id),
	};
	assert.equal(verifyExplanation(js, logs, log, answer).kind, "diagnostic");
	for (const patch of [
		{ log: hash("other") },
		{ line: 222 },
		{ caseId: "setup-go" },
		{ signature: "sync removed" },
		{ from: "1.0.0" },
	])
		assert.throws(() => verifyExplanation(js, logs, log, { ...answer, ...patch }));
});
test("historical failure is not replaced by the retest or mistaken for a new C run", () => {
	const [, failed, retest] = history(cases);
	assert.equal(failed.stop, "invalid_tool");
	assert.equal(failed.final, null);
	assert.equal(retest.compatibleWithC, false);
	assert.deepEqual(
		retest.top?.map((s) => s.line),
		[4, 352, 399],
	);
	assert.deepEqual(retest.lookupDelta, { added: [], lost: [] });
	assert.equal(retest.total.estimatedMicroCny, 11856);
});
