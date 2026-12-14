// Run old and new request IDs against the same SQLite session across a grant change.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage as answer, fauxToolCall } from "@earendil-works/pi-ai";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import { AnalysisRecords, type AnalysisTrace } from "../src/analysis/task.ts";
import { withAgent } from "../src/runtime/startup.ts";

const reads = ["read_dependency", "fetch_release_range"] as const;
const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
function model() {
	return scriptedModel([
		answer(fauxToolCall("find_symbol_usage", { packageName: "example-sdk", ...symbol }), { stopReason: "toolUse" }),
		answer(
			JSON.stringify({
				reviewed: ["r1"],
				locations: [],
				changes: [
					{
						...symbol,
						releaseId: 200,
						evidenceRef: "r1",
						changeType: "removal",
						evidenceSnippet: "Removed `parse` from `example-sdk/legacy`.",
					},
				],
			}),
		),
	]);
}

function temporary(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "scope-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	return dir;
}

for (const mode of ["rules", "agent"] as const) {
	test(`${mode}: expanding B after enqueue only enables queries on new requests`, async (t) => {
		const directory = temporary(t);
		const input = {
			...freezeInput(directory, demoRequest("old")),
			...(mode === "agent" && { agent: settings("faux", "prepared", {}) }),
		};
		const receipt = await withAgent(directory, (host) => host.submitAnalysis(input), {
			tools: { allowedTools: reads },
		});
		const events: AnalysisTrace[] = [];
		await withAgent(
			directory,
			async (host) => {
				const queued = await host.lookupAnalysis("demo", "old");
				assert.equal(queued?.state.status, "pending");
				assert.deepEqual(await host.submitAnalysis(input), receipt);
				const fresh = await host.submitAnalysis({ ...input, analysisId: "new" });
				assert.notEqual(receipt.taskId, fresh.taskId);
				host.harness.resume();
				for (const { taskId } of [receipt, fresh]) await host.harness.waitForTask(taskId, context);
				const old = await host.lookupAnalysis("demo", "old");
				const next = await host.lookupAnalysis("demo", "new");
				assert(old && next);
				function queries(id: string) {
					return events.filter((e) => e.analysisId === id && e.tool?.toolName === "find_symbol_usage").length;
				}
				assert.equal(next.report?.impact.kind, "affected");
				assert.equal(next.report.impact.location.localName, "parseLegacy");
				assert.equal(
					mode === "agent"
						? next.journal?.calls.filter((c) => c.tool === "find_symbol_usage" && c.source === "executed").length
						: queries("new"),
					1,
				);
				assert.deepEqual(
					{
						queries:
							queries("old") +
							(old.journal?.calls.filter((c) => c.tool === "find_symbol_usage" && c.source === "executed")
								.length ?? 0),
						conclusive: old.report?.impact.kind === "affected" || old.report?.impact.kind === "not_found",
					},
					{ queries: 0, conclusive: false },
				);
				assert.deepEqual(old.execution?.allowedTools, reads);
				assert.deepEqual(queued.execution?.allowedTools, reads);
				assert.deepEqual(next.execution?.allowedTools, [...reads, "find_symbol_usage"]);
				if (mode === "agent") {
					assert.equal(old.journal?.calls[0].status, "scope_denied");
					assert.equal(old.journal.facts.queries.length, 0);
					assert.equal(old.journal.attempts.length, 2);
					assert.equal(old.execution?.deadline, queued.execution?.deadline);
				} else {
					assert.equal(old.journal, undefined);
					assert.equal(old.execution?.deadline, undefined);
					assert.equal(old.state.outcome?.status, "failed");
					assert.partialDeepStrictEqual(old.state.outcome.error.detail, { code: "scope_denied" });
				}
				assert.equal((await host.submitAnalysis(input)).taskId, receipt.taskId);
				assert.deepEqual(await host.lookupAnalysis("demo", "old"), old);
			},
			{ tools: { resolveModel: model }, onTrace: (e) => events.push(e) },
		);
	});
	test(`${mode}: a legacy task missing its execution snapshot stops before reading evidence`, async (t) => {
		const dir = temporary(t);
		const input = {
			...freezeInput(dir, demoRequest("legacy")),
			...(mode === "agent" && { agent: settings("faux", "prepared", {}) }),
		};
		await withAgent(dir, async (host) => {
			const { taskId } = await host.submitAnalysis(input);
			await host.harness.commit(async (tx) => {
				const record = await tx.doc(AnalysisRecords, String(taskId), null);
				delete record.execution;
			}, context);
		});
		await withAgent(
			dir,
			async (host) => {
				const { taskId } = await host.submitAnalysis(input);
				host.harness.resume();
				await host.harness.waitForTask(taskId, context);
				const legacy = await host.lookupAnalysis("demo", "legacy");
				assert.equal(legacy?.state.outcome?.status, "failed");
				assert.equal(legacy.state.outcome.error.message, "missing_execution_policy");
				assert.deepEqual(legacy.evidence, []);
				assert.equal(legacy.execution, undefined);
				assert.equal(legacy.journal, undefined);
				assert.equal(legacy.report, undefined);
			},
			{ tools: { resolveModel: model } },
		);
	});
}
