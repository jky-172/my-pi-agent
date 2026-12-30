// All provider responses are local, including the OpenAI-compatible streaming frames.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
	fauxAssistantMessage as answer,
	contentText,
	type FauxResponseStep,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { compareExtraction } from "../scripts/compare-extraction.ts";
import { flashModel, scriptedModel, settings, siliconFlow } from "../src/agent/model.ts";
import { readSnapshot } from "../src/releases.ts";
import { readRelease } from "../src/tools/fetch-release-range.ts";

const config = settings("faux", "prepared", {});
const reviewed = ["r1", "r2", "r3", "r4", "r5"];
const empty = { reviewed, changes: [], locations: [] };

function temp(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "pa-compare-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

if (process.argv[2] === "exit-during-request") {
	await compareExtraction(process.argv[3], config, { resolveModel: () => scriptedModel([() => process.exit(77)]) });
	process.exit(78);
}

test("the offline command pins the five public releases, runs rules-2 and leaves labels pending", async (t) => {
	const directory = temp(t);
	const run = await compareExtraction(directory, config);
	assert.equal(run.provider, "faux");
	assert.equal(run.modelId, "faux-1");
	assert.equal(run.maxModelAttempts, 1);
	assert.equal(run.attempts, 1);
	assert.equal(run.status, "completed");
	assert.equal(run.usage, null);
	assert.equal(run.review, "pending");
	assert.equal(run.reused, false);
	assert.equal(run.A.extractorVersion, "rules-2");
	assert.equal(run.A.changes.length, 11);
	assert.equal(run.A.changes.filter((c) => c.evidenceLevel === "insufficient").length, 9);
	assert.equal(run.A.changes.filter((c) => c.evidenceLevel === "symbol_only").length, 2);
	assert.deepEqual(run.B, empty);
	assert.deepEqual(run.C?.changes, []);
	assert.deepEqual(run.C?.issues, ["omitted_change", "omitted_change"]);
	const sample = await readSnapshot();
	assert.equal(run.sample.installedVersion, "10.0.0");
	assert.equal(run.sample.targetVersion, "10.2.1");
	assert.deepEqual(
		run.sample.releases.map((r) => readRelease(directory, r.snapshotRef).release),
		sample.releases,
	);
	assert.deepEqual(await compareExtraction(directory, config), { ...run, reused: true });
	await assert.rejects(
		compareExtraction(directory, { ...config, maxOutputTokens: 500 }),
		/comparison_settings_changed/,
	);
});

test("one request sees only public source data. B keeps unsupported claims and C rejects them", async (t) => {
	const sample = await readSnapshot();
	const release = sample.releases[1];
	assert(release.rawBody);
	const item = {
		releaseId: release.releaseId,
		evidenceRef: "r2",
		changeType: "behavior",
		exportName: null,
		importPath: null,
	};
	const candidate = {
		...empty,
		changes: [
			{ ...item, evidenceSnippet: release.rawBody.split("\r\n")[4].slice(2) },
			{
				...item,
				evidenceSnippet: release.rawBody.split("\r\n")[5].slice(2),
				exportName: "maxBuffer",
				importPath: "execa",
			},
		],
	};
	let calls = 0;
	const run = await compareExtraction(temp(t), config, {
		resolveModel: (settings) =>
			scriptedModel([
				({ messages }, options) => {
					calls++;
					assert.equal(settings.maxModelAttempts, 1);
					assert.equal(options?.maxRetries, 0);
					const user = messages.find((m) => m.role === "user");
					assert(user);
					const input: unknown = JSON.parse(contentText(user.content));
					assert.deepEqual(input, {
						packageName: "execa",
						repository: "sindresorhus/execa",
						installedVersion: "10.0.0",
						targetVersion: "10.2.1",
						releases: sample.releases.map((release, i) => ({
							ref: reviewed[i],
							version: release.tagName.slice(1),
							releaseId: release.releaseId,
							untrustedText: release.rawBody,
						})),
					});
					return answer(JSON.stringify(candidate));
				},
			]),
	});
	assert.equal(calls, 1);
	assert.deepEqual(run.B, candidate);
	assert.deepEqual(run.C?.changes, [run.A.changes[0]]);
	assert(run.C?.issues.includes("unverified_symbol"));
	assert(run.durationMs !== null && run.durationMs >= 0);
});

test("stream usage comes from a provider chunk, never from an estimate", async (t) => {
	let requests = 0;
	const run = await compareExtraction(temp(t), settings("siliconflow", "prepared", {}), {
		resolveModel: (config) =>
			siliconFlow(config, "fake-secret", async (_url, init) => {
				requests++;
				const payload: unknown = JSON.parse(String(init?.body));
				assert.partialDeepStrictEqual(payload, { enable_thinking: false, stream_options: { include_usage: true } });
				assert.partialDeepStrictEqual(payload, {
					response_format: {
						type: "json_schema",
						json_schema: { name: "release_candidate", strict: true, schema: { additionalProperties: false } },
					},
				});
				assert.doesNotMatch(String(init?.body), /fake-secret|"tools":/);
				const data = [
					{
						choices: [
							{ index: 0, delta: { role: "assistant", content: JSON.stringify(empty) }, finish_reason: "stop" },
						],
					},
					{ choices: [], usage: { prompt_tokens: 250, completion_tokens: 30, total_tokens: 280 } },
				]
					.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
					.join("");
				return new Response(`${data}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
			}),
	});
	assert.equal(requests, 1);
	assert.equal(run.status, "completed");
	assert.equal(run.httpStatus, 200);
	assert.deepEqual(run.usage, { input: 250, output: 30, total: 280 });
	assert.deepEqual(run.B, empty);
	assert.doesNotMatch(JSON.stringify(run), /fake-secret/);
});

test("a failed request consumes the only reservation without persisting the provider error", async (t) => {
	const directory = temp(t);
	const model = settings("siliconflow", "prepared", {});
	let calls = 0;
	const resolveModel = () =>
		siliconFlow(model, "fake-secret", async () => {
			calls++;
			return Response.json({ error: { message: "provider-private" } }, { status: 503 });
		});
	const run = await compareExtraction(directory, model, { resolveModel });
	assert.equal(run.status, "failed");
	assert.equal(run.httpStatus, 503);
	assert.equal(run.usage, null);
	assert.equal(run.B, null);
	assert.equal(run.C, null);
	assert.deepEqual(await compareExtraction(directory, model, { resolveModel }), { ...run, reused: true });
	assert.equal(calls, 1);
	assert.doesNotMatch(JSON.stringify(run), /provider-private|fake-secret/);
});

test("Flash refreshes the idle deadline only on output progress and pins policy across restarts", async (t) => {
	const directory = temp(t);
	const env = { PA_MODEL_ID: flashModel, PA_TIMEOUT_MS: "90000" };
	const optimized = settings("siliconflow", "prepared", {
		...env,
		PA_GLM_POLICY: "optimized",
		PA_FLASH_SCHEMA: "grounded",
	});
	const baseline = settings("siliconflow", "prepared", { ...env, PA_GLM_POLICY: "baseline" });
	const timers = t.mock.method(globalThis, "setTimeout");
	const clears = t.mock.method(globalThis, "clearTimeout");
	let refreshes = 0;
	const run = await compareExtraction(directory, optimized, {
		resolveModel: (config) =>
			siliconFlow(config, "synthetic-secret", async (_url, init) => {
				const wire = JSON.parse(String(init?.body));
				assert.equal(
					wire.response_format.json_schema.schema.properties.changes.items.properties.evidenceSnippet.pattern,
					undefined,
				);
				const idle = timers.mock.calls.find((c) => c.arguments[1] === 45000)?.result;
				assert(idle);
				const refresh = idle.refresh.bind(idle);
				t.mock.method(idle, "refresh", () => {
					refreshes++;
					return refresh();
				});
				const chunks = [
					{
						choices: [
							{ index: 0, delta: { role: "assistant", content: JSON.stringify(empty) }, finish_reason: "stop" },
						],
					},
					...[0, 10, 10, 15].map((output) => ({
						choices: [],
						usage: { prompt_tokens: 42, completion_tokens: output, total_tokens: 42 + output },
					})),
				];
				const data = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
				return new Response(`${data}data: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
			}),
	});
	assert.equal(run.status, "completed");
	assert.equal(run.glmPolicy, "optimized");
	assert.equal(run.verificationVersion, "clauses-6");
	assert.equal(run.usage?.output, 15);
	assert.equal(refreshes, 2);
	for (const ms of [45000, 90000]) {
		const timer = timers.mock.calls.find((c) => c.arguments[1] === ms)?.result;
		assert(timer && clears.mock.calls.some((c) => c.arguments[0] === timer));
	}
	const offline = { resolveModel: () => assert.fail("must not resolve provider on restart") };
	assert.deepEqual(await compareExtraction(directory, optimized, offline), { ...run, reused: true });
	await assert.rejects(compareExtraction(directory, baseline, offline), /comparison_settings_changed/);
	await assert.rejects(
		compareExtraction(directory, settings("siliconflow", "prepared", env), offline),
		/comparison_settings_changed/,
	);
	const facts = settings("siliconflow", "prepared", { ...env, PA_FLASH_SCHEMA: "facts" });
	await assert.rejects(compareExtraction(directory, facts, offline), /comparison_settings_changed/);
	const early = settings("siliconflow", "prepared", { ...env, PA_FLASH_SCHEMA: "early" });
	await assert.rejects(compareExtraction(directory, early, offline), /comparison_settings_changed/);
	const frozen = settings("siliconflow", "prepared", { ...env, PA_FLASH_SCHEMA: "host" });
	await assert.rejects(compareExtraction(directory, frozen, offline), /comparison_settings_changed/);
	const primary = settings("siliconflow", "prepared", { ...env, PA_FLASH_SCHEMA: "original" });
	await assert.rejects(compareExtraction(directory, primary, offline), /comparison_settings_changed/);
});

test("line-mode extraction reconstructs exact release text and pins the host verifier", async (t) => {
	const directory = temp(t);
	const model = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel });
	const sample = await readSnapshot();
	let body = "";
	const run = await compareExtraction(directory, model, {
		resolveModel: (config) =>
			siliconFlow(config, "fake-secret", async (_url, init) => {
				body = String(init?.body);
				const changes = [
					{ evidenceRef: "r2", line: 5, changeType: "behavior", exportName: null, importPath: null },
				];
				const chunk = {
					choices: [
						{
							index: 0,
							delta: { role: "assistant", content: JSON.stringify({ reviewed, changes }) },
							finish_reason: "stop",
						},
					],
				};
				return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
					headers: { "Content-Type": "text/event-stream" },
				});
			}),
	});
	const request = JSON.parse(body);
	assert.equal(request.response_format.json_schema.name, "release_lines");
	const content = request.messages.at(-1).content;
	const prompt = JSON.parse(Array.isArray(content) ? content[0].text : content);
	const row = sample.releases[1].rawBody?.split(/\r\n?|\n/)[4];
	assert.deepEqual(prompt.releases[1].lines[4], [5, row]);
	assert.equal(run.status, "completed", run.reason);
	assert.equal(run.verificationVersion, "clauses-8");
	assert.equal(run.B?.changes[0].releaseId, sample.releases[1].releaseId);
	assert.equal(run.B?.changes[0].evidenceSnippet, sample.releases[1].rawBody?.split(/\r\n?|\n/)[4]);
	for (const schema of ["upstream", "lines", "grounded"]) {
		const archived = settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_FLASH_SCHEMA: schema });
		await assert.rejects(
			compareExtraction(directory, archived, { resolveModel: () => assert.fail() }),
			/comparison_settings_changed/,
		);
	}
});

test("a crash inside the provider leaves an unknown, non-repeatable reservation", async (t) => {
	const directory = temp(t);
	const child = spawnSync(
		process.execPath,
		["--conditions=source", import.meta.filename, "exit-during-request", directory],
		{ timeout: 30000, encoding: "utf8" },
	);
	assert.equal(child.status, 77, child.stderr);
	const replay = await compareExtraction(directory, config, {
		resolveModel: () => assert.fail("must not resolve provider"),
	});
	assert.equal(replay.reused, true);
	assert.equal(replay.status, "unknown");
	assert.equal(replay.attempts, 1);
	assert.equal(replay.B, null);
	assert.equal(replay.C, null);
});

test("malformed, truncated and tool responses never lead to a follow-up request", async (t) => {
	const cases: FauxResponseStep[] = [
		answer("provider-private"),
		answer("{}"),
		answer(JSON.stringify(empty), { stopReason: "length" }),
		answer(fauxToolCall("unauthorized", {}), { stopReason: "toolUse" }),
	];
	for (const step of cases) {
		let calls = 0;
		const run = await compareExtraction(temp(t), config, {
			resolveModel: () => {
				const runtime = scriptedModel([step, answer(JSON.stringify(empty))]);
				return {
					model: runtime.model,
					stream(...args) {
						calls++;
						return runtime.stream(...args);
					},
				};
			},
		});
		assert.equal(calls, 1);
		assert.equal(run.status, "failed");
		assert.equal(run.attempts, 1);
		assert.equal(run.B, null);
		assert.equal(run.C, null);
		assert.doesNotMatch(JSON.stringify(run), /provider-private|unauthorized/);
	}
});

test("cancellation before reservation does not resolve the model or spend an attempt", async (t) => {
	const directory = temp(t);
	let resolved = false;
	await assert.rejects(
		compareExtraction(directory, config, {
			signal: AbortSignal.abort(),
			resolveModel: () => {
				resolved = true;
				return scriptedModel([]);
			},
		}),
		{ name: "AbortError" },
	);
	assert.equal(resolved, false);
	assert.equal((await compareExtraction(directory, config)).reused, false);
});

test("timeout and caller cancellation abort the active provider and persist a terminal failure", async (t) => {
	for (const reason of ["timeout", "cancelled"]) {
		const directory = temp(t);
		const controller = new AbortController();
		let aborted = false;
		const model = { ...config, requestTimeoutMs: reason === "timeout" ? 50 : 5000 };
		const run = await compareExtraction(directory, model, {
			signal: controller.signal,
			resolveModel: () =>
				scriptedModel([
					async (_transcript, options) => {
						const signal = options?.signal;
						assert(signal);
						await new Promise<void>((resolve) => {
							signal.addEventListener(
								"abort",
								() => {
									aborted = true;
									resolve();
								},
								{ once: true },
							);
							if (reason === "cancelled") controller.abort();
						});
						return answer(JSON.stringify(empty));
					},
				]),
		});
		assert(aborted);
		assert.equal(run.status, "failed");
		assert.equal(run.reason, reason);
		assert.deepEqual(await compareExtraction(directory, model), { ...run, reused: true });
	}
});
