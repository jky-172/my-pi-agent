// Compare two Flash policies on the same twelve task starts. Only the caller can supply transport.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analysisPrompt } from "../../src/agent/context.ts";
import { settings } from "../../src/agent/model.ts";
import { demoRequest, freezeInput } from "../../src/analysis/snapshots.ts";
import { type Run, runCase, schedule, tasks } from "./agent-runs.ts";
import { gold, scorePairs } from "./agent-score.ts";

type Variant = "baseline" | "optimized";
type Observation = Omit<Run, "attempts"> & { variant: Variant; firstInputSha256: string };
type Attempt = Run["attempts"][number] & { variant: Variant };

const model = "zai-org/GLM-5.3-Flash";
const reference = join(import.meta.dirname, "../../experiments/glm-53/agent-live");
const files = ["expected-runs.json", "attempts.jsonl", "observations.jsonl", "pairs.json"];

function sha(value: string) {
	return createHash("sha256").update(value).digest("hex");
}

function lines<T>(directory: string, file: string): T[] {
	return readFileSync(join(directory, file), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

function expected() {
	const manifest = JSON.parse(readFileSync(join(reference, "manifest.json"), "utf8"));
	const promptHash = sha(analysisPrompt("upgrade-4"));
	assert.equal(promptHash, manifest.promptHash);
	const snapshots = lines<Run>(reference, "observations.jsonl");
	const rows = schedule(false, "siliconflow").flatMap((item, i) => {
		const { id, projectHash, releaseHashes } = snapshots[i];
		assert.equal(item.id, id);
		const order: Variant[] = i % 2 === 0 ? ["baseline", "optimized"] : ["optimized", "baseline"];
		return order.map((variant) => {
			const config = settings("siliconflow", item.config.start, {
				PA_MODEL_ID: model,
				PA_GLM_POLICY: variant,
				PA_FLASH_SCHEMA: "original",
			});
			assert.deepEqual(
				[
					config.requestTimeoutMs,
					config.taskTimeoutMs,
					config.maxModelAttempts,
					config.maxToolCalls,
					config.maxOutputTokens,
				],
				[variant === "baseline" ? 45000 : 90000, 300000, 4, 8, 2048],
			);
			return { ...item, variant, projectHash, releaseHashes, config };
		});
	});
	return { model, promptHash, retries: 0, temperature: 0, gold, rows };
}

function checkFixtures(plan: ReturnType<typeof expected>) {
	// Verify local fixtures against the original evidence before any provider request.
	const directory = mkdtempSync(join(tmpdir(), "pa-flash-inputs-"));
	try {
		for (const task of tasks) {
			const row = plan.rows.find((r) => r.task.id === task.id);
			assert(row);
			const input = freezeInput(directory, {
				...demoRequest(row.id, task.projectId),
				packageName: task.packageName,
				targetVersion: task.targetVersion,
				releaseIds: [task.release],
			});
			assert.equal(input.projectSnapshotRef, row.projectHash);
			assert.deepEqual(input.releaseSnapshotRefs, row.releaseHashes);
		}
	} finally {
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

function compute(directory: string) {
	const plan = expected();
	assert.deepEqual(JSON.parse(readFileSync(join(directory, files[0]), "utf8")), plan);
	const turns = lines<Attempt>(directory, files[1]);
	const observations = lines<Observation>(directory, files[2]);
	assert.equal(observations.length, plan.rows.length);
	const collected: Record<Variant, Run[]> = { baseline: [], optimized: [] };
	const seen = new Set<string>();
	let index = 0;
	for (const [i, row] of observations.entries()) {
		const target = plan.rows[i];
		assert.deepEqual(
			[row.id, row.variant, row.projectHash, row.releaseHashes],
			[target.id, target.variant, target.projectHash, target.releaseHashes],
		);
		assert.match(row.firstInputSha256, /^[a-f0-9]{64}$/);
		if (i % 2 === 1)
			assert.equal(row.firstInputSha256, observations[i - 1].firstInputSha256, "Initial prompts or tools differ");
		const attempts = turns.slice(index, index + row.budget.attempts);
		assert(attempts.length > 0);
		for (const attempt of attempts) {
			assert.equal(attempt.variant, row.variant);
			assert(!seen.has(attempt.attemptId), "Reused model attempt");
			seen.add(attempt.attemptId);
		}
		index += attempts.length;
		collected[row.variant].push({ ...row, attempts });
	}
	assert.equal(index, turns.length);
	const baseline = scorePairs(collected.baseline);
	const optimized = scorePairs(collected.optimized);
	function outcome(variant: Variant, i: number) {
		const row = collected[variant][i];
		const mark = (variant === "baseline" ? baseline : optimized).marks[i];
		return {
			strict: mark.strict,
			reason: mark.reason,
			durationMs: row.durationMs,
			sent: row.budget.sent,
			timeouts: row.attempts.filter((a) => a.status === "timeout").length,
		};
	}
	const pairs = baseline.marks.map(({ id }, i) => ({
		id,
		baseline: outcome("baseline", i),
		optimized: outcome("optimized", i),
	}));
	return { baseline, optimized, pairs };
}

function hashes(directory: string) {
	return Object.fromEntries(files.map((file) => [file, sha(readFileSync(join(directory, file), "utf8"))]));
}

/** Verify the plan, immutable evidence and archived scores without invoking a provider. */
export function replayFlashAgent(directory: string) {
	assert.deepEqual(
		hashes(directory),
		JSON.parse(readFileSync(join(directory, "checksums.json"), "utf8")),
		"Flash agent checksums differ",
	);
	const result = compute(directory);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, files[3]), "utf8")), result);
	return result;
}

/** Interleave baseline and treatment, using a separate Durable directory for every task. */
export async function runFlashAgent(directory: string, key: string, requestForRun: (runId: string) => typeof fetch) {
	const plan = expected();
	checkFixtures(plan);
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	const write = (file: string, value: unknown) =>
		writeFileSync(join(directory, file), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
	const append = (file: string, value: unknown) =>
		appendFileSync(join(directory, file), `${JSON.stringify(value)}\n`, { flush: true });
	write(files[0], plan);
	for (const item of plan.rows) {
		const { variant, id } = item;
		const request = requestForRun(`${variant}-${id}`);
		let firstInputSha256 = "";
		const { attempts, ...observation } = await runCase(item, {
			kind: "siliconflow",
			key,
			requestForRun: () => async (url, init) => {
				// Later turns may legitimately differ as the model requests different tools.
				if (!firstInputSha256) {
					assert(typeof init?.body === "string");
					const body = JSON.parse(init.body);
					firstInputSha256 = sha(JSON.stringify([body.messages, body.tools]));
				}
				return request(url, init);
			},
		});
		for (const turn of attempts) append(files[1], { variant, ...turn });
		append(files[2], { variant, firstInputSha256, ...observation });
	}
	write(files[3], compute(directory));
	write("checksums.json", hashes(directory));
	return replayFlashAgent(directory);
}
