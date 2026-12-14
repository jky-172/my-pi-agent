// Inspect real transaction publications in addition to the independent process-recovery experiments.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { CommitPublication } from "@earendil-works/pi-durable";
import { demoRequest, freezeInput, snapshotPath } from "../src/analysis/snapshots.ts";
import { AnalysisRecords, type AnalysisTrace } from "../src/analysis/task.ts";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { type Agent, runService, withAgent } from "../src/runtime/startup.ts";

function temporary(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "analysis-task-"));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	return directory;
}

test("the request, each evidence prefix and the final report share their task's storage transaction", async (t) => {
	const directory = temporary(t);
	const publications: CommitPublication[] = [];
	const trace: AnalysisTrace[] = [];
	const saved = await withAgent(
		directory,
		async (agent) => {
			agent.harness.observeCommits({ advance: (p) => publications.push(p), end: () => {} });
			const input = freezeInput(directory, demoRequest("atomic"));
			const { taskId } = await agent.submitAnalysis(input);
			agent.harness.resume();
			await agent.harness.waitForTask(taskId, context);
			return agent.lookupAnalysis("demo", "atomic");
		},
		{ onTrace: (event) => trace.push(event) },
	);
	assert(saved?.report);
	const { evidence, report, taskId, execution } = saved;
	assert.deepEqual(execution?.allowedTools, ["read_dependency", "fetch_release_range", "find_symbol_usage"]);
	assert.equal(execution.deadline, undefined);
	const phases = ["read_dependency", "load_releases", "extract_changes", "find_usage", "assess_impact", "finalize"];
	assert.deepEqual(
		evidence.map((item) => item.kind),
		phases.slice(0, -1),
	);
	const records = publications.filter((p) =>
		p.changes.some((c) => c.type === "document" && c.record.kind === AnalysisRecords.definition.kind),
	);
	assert.equal(records.length, 7);
	const [creation] = records;
	const mappings = publications.filter((p) =>
		p.changes.some((c) => c.type === "document" && c.record.kind === "personal.analysis-request"),
	);
	assert.deepEqual(
		mappings.map((p) => p.seq),
		[creation.seq],
	);
	assert(
		creation.changes.some(
			(c) =>
				c.type === "document" &&
				c.kind === "change" &&
				c.record.kind === "personal.analysis-request" &&
				c.value.taskId === taskId,
		),
	);
	for (const [i, publication] of records.entries()) {
		const task = publication.changes.find((c) => c.type === "task");
		const doc = publication.changes.find(
			(c) => c.type === "document" && c.record.kind === AnalysisRecords.definition.kind,
		);
		assert(task && task.value.id === taskId);
		assert(doc?.type === "document" && doc.kind === "change");
		assert.equal(doc.record.key, String(taskId));
		const { state } = task.value;
		if (i < phases.length) {
			assert.equal(state.status, i === 0 ? "pending" : "running");
			assert.deepEqual(state.checkpoint, { phase: phases[i] });
			assert.deepEqual(doc.value, { execution, evidence: evidence.slice(0, i) });
		} else {
			assert.equal(state.status, "terminal");
			assert.partialDeepStrictEqual(state.outcome, { status: "completed", result: { reportId: report.reportId } });
			assert.deepEqual(doc.value, { execution, evidence, report });
		}
	}
	const commits = trace.filter((e) => e.kind === "committed");
	assert.deepEqual(
		commits.map((e) => e.phase),
		phases,
	);
	for (const [i, event] of commits.entries()) {
		assert.equal(event.next, phases[i + 1]);
		assert.deepEqual(event.evidenceRefs, report.evidenceRefs.slice(0, i + 1));
	}
});

test("reuse on retry before, during and after scheduling, reject changed input, isolate owners and new requests", async (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, demoRequest("request"));
	let retry: ReturnType<Agent["submitAnalysis"]> | undefined;
	let running: Agent | undefined;
	const first = await withAgent(
		directory,
		async (agent) => {
			running = agent;
			assert.equal(await agent.lookupAnalysis("demo", "request"), undefined);
			await assert.rejects(agent.submitAnalysis(undefined), { code: "invalid_input" });
			await assert.rejects(agent.submitAnalysis({ ...input, targetVersion: () => "2.0.0" }), {
				code: "invalid_input",
			});
			await assert.rejects(agent.submitAnalysis({ ...input, apiKey: "invalid" }), { code: "invalid_input" });
			const original = await agent.submitAnalysis(input);
			assert.deepEqual(await agent.submitAnalysis(input), original);
			await assert.rejects(agent.submitAnalysis({ ...input, targetVersion: "3.0.0" }), { code: "request_conflict" });
			const other = await agent.submitAnalysis({ ...input, ownerId: "other" });
			const next = await agent.submitAnalysis({ ...input, analysisId: "new" });
			assert.equal(new Set([original.taskId, other.taskId, next.taskId]).size, 3);
			agent.harness.resume();
			for (const receipt of [original, other, next]) await agent.harness.waitForTask(receipt.taskId, context);
			assert(retry);
			assert.deepEqual(await retry, original);
			const tasks = await agent.harness.commit((tx) => tx.scanTasks({}, 10), context);
			assert.equal(tasks.items.length, 3);
			for (const [owner, id, receipt] of [
				["demo", "request", original],
				["other", "request", other],
				["demo", "new", next],
			] as const) {
				const stored = await agent.lookupAnalysis(owner, id);
				assert(stored?.report);
				assert.equal(stored.report.ownerId, owner);
				assert.equal(stored.report.analysisId, id);
				assert.equal(stored.report.taskId, receipt.taskId);
				assert(stored.report.evidenceRefs.every((ref) => ref.startsWith(`${receipt.taskId}/`)));
			}
			return agent.lookupAnalysis("demo", "request");
		},
		{
			tools: {
				authorize: (scope) =>
					(scope.ownerId === "demo" || scope.ownerId === "other") &&
					scope.projectId === input.projectId &&
					scope.projectSnapshotRef === input.projectSnapshotRef,
			},
			onTrace: (event) => {
				if (event.analysisId === "request" && event.kind === "phase_started" && event.phase === "load_releases")
					retry = running?.submitAnalysis(input);
			},
		},
	);
	assert(first?.report);
	const calls: AnalysisTrace[] = [];
	await runService(
		directory,
		async (agent) => {
			assert.deepEqual(await agent.submitAnalysis(input), {
				taskId: first.taskId,
				reportId: first.report?.reportId,
			});
			assert.deepEqual(await agent.lookupAnalysis("demo", "request"), first);
		},
		{ onTrace: (e) => calls.push(e) },
	);
	assert.deepEqual(calls, []);
});

test("only the guard holder can open and resume, and the service runs registered pending tasks without resubmission", async (t) => {
	const directory = temporary(t);
	const queued = await withAgent(directory, async (agent) => {
		const receipt = await agent.submitAnalysis(freezeInput(directory, demoRequest("paused", "project-a")));
		const denied: string[] = [];
		await assert.rejects(
			runService(directory, async () => assert.fail("second writer"), { observe: (event) => denied.push(event) }),
			InstanceBusyError,
		);
		assert.deepEqual(denied, ["guard_acquiring", "guard_rejected"]);
		assert.equal((await agent.lookupAnalysis("demo", "paused"))?.state.status, "pending");
		return receipt;
	});
	await runService(directory, async (agent) => {
		await agent.harness.waitForTask(queued.taskId, context);
		const saved = await agent.lookupAnalysis("demo", "paused");
		assert.equal(saved?.report?.impact.kind, "not_found");
		assert.equal(saved?.taskId, queued.taskId);
	});
});

test("insufficient evidence completes with uncertain, explicit cancellation aborts", async (t) => {
	const directory = temporary(t);
	await withAgent(directory, async (agent) => {
		const input = freezeInput(directory, { ...demoRequest("weak"), targetVersion: "1.1.0", releaseIds: ["symbol"] });
		const weak = await agent.submitAnalysis(input);
		const cancel = await agent.submitAnalysis({ ...input, analysisId: "cancel" });
		await agent.harness.abortTask(cancel.taskId, context);
		agent.harness.resume();
		await agent.harness.waitForTask(weak.taskId, context);
		await agent.harness.waitForTask(cancel.taskId, context);
		const saved = await agent.lookupAnalysis("demo", "weak");
		assert.equal(saved?.state.outcome?.status, "completed");
		assert.equal(saved?.report?.impact.kind, "uncertain");
		assert.equal(saved.report.impact.reason, "missing_import_path");
		const aborted = await agent.lookupAnalysis("demo", "cancel");
		assert.equal(aborted?.state.outcome?.status, "aborted");
		assert.equal(aborted.report, undefined);
	});
});

test("corrupt release is a terminal business failure with its earlier dependency evidence still queryable", async (t) => {
	const directory = temporary(t);
	const input = freezeInput(directory, demoRequest("broken"));
	const { taskId } = await withAgent(directory, async (agent) => {
		const receipt = await agent.submitAnalysis(input);
		writeFileSync(snapshotPath(directory, input.releaseSnapshotRefs[0]), "{}");
		agent.harness.resume();
		await agent.harness.waitForTask(receipt.taskId, context);
		return receipt;
	});
	await withAgent(directory, async (agent) => {
		const saved = await agent.lookupAnalysis("demo", "broken");
		assert(saved);
		assert.equal(saved.state.status, "terminal");
		assert.equal(saved.state.outcome.status, "failed");
		assert.deepEqual(saved.state.outcome.error.detail, {
			ownerId: "demo",
			analysisId: "broken",
			taskId,
			phase: "load_releases",
			code: "snapshot_invalid",
			evidenceRefs: [`${taskId}/read_dependency`],
			retryable: false,
		});
		assert.deepEqual(
			saved.evidence.map((e) => e.kind),
			["read_dependency"],
		);
		assert.equal(saved.report, undefined);
		assert.deepEqual(await agent.submitAnalysis(input), { taskId });
	});
});

test("reject a stored evidence sequence inconsistent with the checkpoint before computing a result", async (t) => {
	const directory = temporary(t);
	await withAgent(directory, async (agent) => {
		const { taskId } = await agent.submitAnalysis(freezeInput(directory, demoRequest("inconsistent")));
		// Simulate a bad document using only the public Durable API in this isolated database.
		await agent.harness.commit(async (tx) => {
			const record = await tx.doc(AnalysisRecords, String(taskId), null);
			record.evidence.push({ kind: "extract_changes", value: [] });
		}, context);
		agent.harness.resume();
		await agent.harness.waitForTask(taskId, context);
		const saved = await agent.lookupAnalysis("demo", "inconsistent");
		assert.equal(saved?.state.outcome?.status, "failed");
		assert.partialDeepStrictEqual(saved.state.outcome.error.detail, {
			phase: "read_dependency",
			code: "evidence_missing",
		});
		assert.equal(saved.report, undefined);
	});
});
