// Interrupt SQLite after the sealed receipt, reopen before scheduling and verify exactly one settlement.
import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { spawnExperiment } from "../scripts/experiment-child.ts";
import { isolated } from "../scripts/proactive-fixtures.ts";
import { encode, read, seal } from "../scripts/rsi/archive.ts";
import { custodian, type Roots } from "../scripts/rsi/week8/custodian.ts";
import { replay, run } from "../scripts/rsi/week8/main.ts";
import { type Plan, pair } from "../scripts/rsi/week8/pair.ts";
import { resume } from "../scripts/rsi/week9/custodian.ts";
import { launch, prepare, replay as replayWindow, run as runWindow } from "../scripts/rsi/week9/main.ts";
import { futureCases, projection, select, syntheticWindow } from "../scripts/rsi/week9/window.ts";
import { p0 } from "../src/evolution/policy.ts";
import { Evolution, scopeKey } from "../src/evolution/registry.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { offlineHost } from "../src/web/offline.ts";

for (const mode of ["resume", "revoke", "drift"] as const) {
	test(`stored personal replay survives process death: ${mode}`, async () => {
		await isolated(async (dir) => {
			const { child, closed, cleanup, stderr } = spawnExperiment("../test/rsi-crash-child.ts", [dir], () => {});
			let taskId: number;
			try {
				const reply = await Promise.race([once(child, "message"), closed]);
				assert(reply, stderr());
				assert.equal(reply[0].kind, "sealed");
				taskId = reply[0].taskId;
				assert(child.kill("SIGKILL"));
				await closed;
			} finally {
				await cleanup();
			}
			const host = offlineHost(["demo"]);
			const after = await withAgent(
				dir,
				async (agent) => {
					await host.beforeResume(agent);
					const scope = host.scope("demo", "project-b", "example-sdk");
					const key = scopeKey(scope);
					const saved = await agent.harness.snapshot(Evolution, key, context);
					assert(saved && saved.batches.length === 1);
					const [batch] = saved.batches;
					assert.equal(batch.taskId, taskId);
					assert.equal(batch.state.kind, "sealed");
					assert.equal(batch.state.decision.kind, "blocked");
					if (mode === "revoke")
						await agent.evolution.settings(scope, {
							kind: "revoke",
							revision: saved.revision,
							signalId: batch.signalIds[0],
						});
					if (mode === "drift")
						await agent.harness.commit(async (tx) => {
							const { state } = (await tx.doc(Evolution, key, null)).batches[0];
							assert.equal(state.kind, "sealed");
							state.inputPin = "0".repeat(64);
						}, context);
					const done = await agent.harness.waitForTask(batch.taskId, context);
					assert.equal(done.state.outcome.status, "completed");
					assert.equal(
						done.state.outcome.result.reason,
						mode === "resume" ? "no_independent_labels" : mode === "revoke" ? "revoked" : "seal_drift",
					);
					await agent.scheduler.tick();
					const records = await agent.evolution.records(scope);
					assert(records);
					assert.equal(records.batches.length, 1);
					assert.equal(records.batches[0].status, "settled");
					assert.equal(records.batches[0].trials.length, mode === "resume" ? 1 : 0);
					return records;
				},
				host,
			);
			const next = offlineHost(["demo"]);
			await withAgent(
				dir,
				async (agent) => {
					await next.beforeResume(agent);
					await agent.scheduler.tick();
					assert.deepEqual(await agent.evolution.records(next.scope("demo", "project-b", "example-sdk")), after);
				},
				next,
			);
		});
	});
}

test("sealed pair survives SIGKILL, replays read-only and rejects gaps, drift, unknown fees and signature replay", async () => {
	await isolated(async (dir) => {
		const original = join(dir, "original");
		const result = await run(original);
		assert.equal(result.independentValidation.kind, "not_run");
		assert.equal(result.archive.kind, "synthetic-drill");
		assert.equal(result.live, "P0");
		assert.equal(result.approved, null);
		const clean = join(dir, "clean");
		cpSync(original, clean, { recursive: true });
		const { roots, version } = read<{ roots: Roots; version: string }>(clean, "audit.json");
		const prediction = join(clean, "predictions");
		const check = () => replay(clean, result.pin);
		assert.deepEqual(check(), result);
		assert.deepEqual(check(), result);
		const verify = custodian(clean, roots).verifiedArchive;
		assert.throws(() => verify("0".repeat(64)), /version_drift/);
		const cell = join(prediction, "cell-candidate.json");
		const temp = join(dir, "held");
		renameSync(cell, temp);
		assert.throws(check, /missing_or_unregistered/);
		renameSync(temp, cell);
		for (const file of [cell, join(clean, "private", "labels.json"), join(clean, "public", "plan.json")]) {
			const bytes = readFileSync(file);
			writeFileSync(file, Buffer.concat([bytes, Buffer.from(" ")]));
			assert.throws(check, /archive_drift/);
			writeFileSync(file, bytes);
		}
		const receipt = read<{ body: string; owner: string; reviewer: string }>(clean, "receipt.json");
		writeFileSync(join(clean, "receipt.json"), encode({ ...receipt, reviewer: receipt.owner }));
		assert.throws(() => verify(version), /reviewer_signature/);
		writeFileSync(join(prediction, "usage.json"), encode({ settled: false }));
		renameSync(join(prediction, "seal.json"), join(dir, "previous"));
		const changed = seal(prediction);
		assert.throws(() => custodian(clean, { ...roots, predictions: changed }).verifiedArchive(version), /cost_drift/);
		const publicDir = join(clean, "public");
		const plan = read<Plan>(publicDir, "plan.json");
		plan.inputs[1] = plan.inputs[0];
		writeFileSync(join(publicDir, "plan.json"), encode(plan));
		renameSync(join(publicDir, "seal.json"), join(dir, "old-plan"));
		const duplicate = seal(publicDir);
		assert.throws(() => pair(clean, duplicate), /duplicate_case/);
	});
});

test("only earlier distinct valid signals from the same project enable the synthetic M0 trial", () => {
	const window = syntheticWindow();
	const [first, second] = window.history;
	assert.equal(select(window).policy.commonJsCalls, true);
	assert.deepEqual(select({ ...window, history: [] }).policy, p0);
	for (const invalid of [
		{ ...second, session: "other" },
		{ ...second, scope: { ...second.scope, ownerId: "different" } },
		{ ...second, scope: { ...second.scope, projectId: "other" } },
		{ ...second, scope: { ...second.scope, packageName: "other" } },
		...[
			{ createdAt: window.cutoff },
			{ expiresAt: window.cutoff },
			{ revoked: true },
			{ generation: 0 },
			{ id: first.signal.id },
			{ replayMissingAtCapture: true },
			{ snapshot: first.signal.snapshot },
			{ releaseId: first.signal.releaseId },
			{ reportId: first.signal.reportId },
			{ feedbackType: "false_positive" as const },
		].map((fields) => ({ ...second, signal: { ...second.signal, ...fields } })),
	])
		assert.deepEqual(select({ ...window, history: [first, invalid] }).policy, p0);
	const { future } = futureCases();
	assert.equal(projection(window, future).length, 4);
	const item = future[0];
	assert.throws(() => projection(window, [{ ...item, at: window.cutoff - 1 }]), /window_scope/);
	assert.throws(() => projection(window, [{ ...item, releaseId: first.signal.releaseId }]), /window_leak/);
	assert.throws(() => projection(window, [item, { ...item, releaseId: 999 }]), /window_leak/);
	assert.throws(() => projection(window, [{ ...item, input: { ...item.input, before: [] } }]), /missing_package_pair/);
});

test("a missing key, a foreign binding or a changed pair cannot resume an interrupted custodian", async () => {
	await isolated(async (temp) => {
		const dir = join(temp, "archive"),
			vault = join(temp, "vault");
		mkdirSync(vault);
		const { operation } = await prepare(dir, vault);
		await launch(vault, operation, "sealed");
		const recover = () => resume(vault, operation, () => assert.fail("unexpected advance"));
		assert.throws(() => resume(vault, "other", () => {}), /wrong_operation/);
		const key = join(vault, "reviewer.pem"),
			saved = join(vault, "saved.pem");
		renameSync(key, saved);
		assert.throws(recover, /ENOENT/);
		renameSync(saved, key);
		const cell = join(dir, "predictions", "cell-with.json");
		const bytes = readFileSync(cell);
		writeFileSync(cell, Buffer.concat([bytes, Buffer.from(" ")]));
		assert.throws(recover, /archive_drift/);
		assert(!existsSync(join(dir, "receipt.json")));
		writeFileSync(cell, bytes);
		await launch(vault, operation, "receipt");
		renameSync(join(dir, "receipt.json"), join(vault, "missing"));
		assert.throws(recover, /ENOENT/);
		assert(!existsSync(join(dir, "receipt.json")));
	});
});

test("three full custodian deaths preserve the original pair and single settlement, clean replay needs no vault", async () => {
	await isolated(async (dir) => {
		const original = join(dir, "archive"),
			copy = join(dir, "clean");
		const audit = await runWindow(original);
		assert.deepEqual(audit.interruptions, ["sealed", "receipt", "settled"]);
		assert.equal(audit.summary.usage.workerInvocations, 2);
		assert.equal(audit.summary.usage.retries, 0);
		assert.equal(audit.independentValidation.kind, "not_run");
		assert.equal(audit.live, "P0");
		assert.equal(audit.approved, null);
		assert.equal(audit.summary.positives, 2);
		assert.equal(audit.summary.controls, 2);
		assert(!existsSync(join(original, "owner.pem")));
		cpSync(original, copy, { recursive: true });
		assert.deepEqual(replayWindow(copy, audit.external), audit);
		const { reportOnly } = read<{
			reportOnly: { format: string; ranking: { withoutChanged: boolean; withChanged: boolean }[] };
		}>(copy, "score.json");
		assert.equal(reportOnly.format, "skipped");
		assert(reportOnly.ranking.some((row) => row.withoutChanged && row.withChanged));
		writeFileSync(join(copy, "receipt.json"), "{}");
		assert.throws(() => replayWindow(copy, audit.external), /archive_drift/);
	});
});
