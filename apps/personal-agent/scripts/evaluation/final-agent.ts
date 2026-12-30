// Repeat the original twelve starts with the frozen Flash host. Use the original strict scorer.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verifierFor } from "../../src/agent/candidate-payload.ts";
import { analysisPrompt } from "../../src/agent/context.ts";
import { flashModel, settings } from "../../src/agent/model.ts";
import { type Run, runCase, schedule } from "./agent-runs.ts";
import { scorePairs } from "./agent-score.ts";
import { replayFlashAgent } from "./flash-agent.ts";
import { sha } from "./inputs.ts";

const old = join(import.meta.dirname, "../../experiments/glm-53-flash/agent");
type Observation = Omit<Run, "attempts"> & { firstInputSha256: string };
function lines<T>(directory: string, name: string): T[] {
	return readFileSync(join(directory, name), "utf8")
		.trimEnd()
		.split("\n")
		.map((row) => JSON.parse(row));
}

function plan() {
	const reference = lines<Observation & { variant: string }>(old, "observations.jsonl").filter(
		(r) => r.variant === "optimized",
	);
	const promptHash = sha(analysisPrompt("upgrade-4"));
	assert.equal(promptHash, JSON.parse(readFileSync(join(old, "expected-runs.json"), "utf8")).promptHash);
	const rows = schedule(false, "siliconflow").map((task, i) => {
		const { id, firstInputSha256, projectHash, releaseHashes } = reference[i];
		assert.equal(id, task.id);
		const config = settings("siliconflow", task.config.start, { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: "host" });
		assert(config.modelId === flashModel && config.flashSchema === "host" && config.glmPolicy === "optimized");
		assert.equal(verifierFor(config), "clauses-3");
		assert.deepEqual(
			[
				config.requestTimeoutMs,
				config.taskTimeoutMs,
				config.maxModelAttempts,
				config.maxToolCalls,
				config.maxOutputTokens,
			],
			[90000, 300000, 4, 8, 2048],
		);
		return { ...task, config, firstInputSha256, projectHash, releaseHashes };
	});
	return { model: flashModel, promptHash, rows };
}

function score(directory: string) {
	const expected = plan();
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "plan.json"), "utf8")), expected);
	const observed = lines<Observation>(directory, "observations.jsonl");
	const turns = lines<Run["attempts"][number]>(directory, "attempts.jsonl");
	assert.equal(observed.length, expected.rows.length);
	let start = 0;
	const runs = observed.map((o, i) => {
		const target = expected.rows[i];
		assert.deepEqual(
			[o.id, o.projectHash, o.releaseHashes, o.firstInputSha256],
			[target.id, target.projectHash, target.releaseHashes, target.firstInputSha256],
		);
		const attempts = turns.slice(start, start + o.budget.attempts);
		assert(attempts.length);
		start += attempts.length;
		return { ...o, attempts };
	});
	assert.equal(start, turns.length);
	const current = scorePairs(runs);
	const previous = replayFlashAgent(old);
	const pairs = current.marks.map(({ id, strict, reason, arm }, i) => {
		const row = previous.pairs[i];
		assert.equal(id, row.id);
		const run = runs[i];
		return {
			id,
			arm,
			baseline: row.baseline,
			optimized: row.optimized,
			final: {
				strict,
				reason,
				durationMs: run.durationMs,
				sent: run.budget.sent,
				timeouts: run.attempts.filter((a) => a.status === "timeout").length,
			},
		};
	});
	const comparison = (["M0", "M1"] as const).map((arm) => {
		const rows = pairs.filter((p) => p.arm === arm);
		const wins = rows.filter((p) => !p.optimized.strict && p.final.strict).length;
		const losses = rows.filter((p) => p.optimized.strict && !p.final.strict).length;
		return {
			arm,
			original: previous.optimized.groups[arm].strict,
			final: current.groups[arm].strict,
			wins,
			ties: rows.length - wins - losses,
			losses,
		};
	});
	return { current, pairs, comparison };
}

export function replayFinalAgent(directory: string) {
	const result = score(directory);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "scores.json"), "utf8")), result);
	return result;
}

export async function runFinalAgent(directory: string, key: string, requestForRun: (id: string) => typeof fetch) {
	replayFlashAgent(old);
	const schedule = plan();
	mkdirSync(directory);
	const write = (name: string, value: unknown) =>
		writeFileSync(join(directory, name), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
	const append = (name: string, value: unknown) =>
		appendFileSync(join(directory, name), `${JSON.stringify(value)}\n`, { flush: true });
	write("plan.json", schedule);
	for (const row of schedule.rows) {
		const request = requestForRun(row.id);
		let firstInputSha256 = "";
		const { attempts, ...observation } = await runCase(row, {
			kind: "siliconflow",
			key,
			requestForRun: () => async (url, init) => {
				if (!firstInputSha256) {
					assert(typeof init?.body === "string");
					const body = JSON.parse(init.body);
					firstInputSha256 = sha(JSON.stringify([body.messages, body.tools]));
					assert.equal(
						firstInputSha256,
						row.firstInputSha256,
						"First request differs from the matching historical task",
					);
				}
				return request(url, init);
			},
		});
		assert.equal(firstInputSha256, row.firstInputSha256);
		for (const attempt of attempts) append("attempts.jsonl", attempt);
		append("observations.jsonl", { ...observation, firstInputSha256 });
	}
	write("scores.json", score(directory));
	return replayFinalAgent(directory);
}
