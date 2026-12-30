// Local HTTP doubles exercise the real Pi adapter and SQLite task against the archived public GitHub page.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { compile } from "@earendil-works/pi-schema";
import { configuration, grants, hash, permissions, retest } from "../scripts/npm-p0/projects.ts";
import { replay } from "../scripts/npm-p0/recompute.ts";
import type { Run } from "../scripts/npm-p0/session.ts";
import { releasePages } from "../scripts/npm-p0/transport.ts";
import { newJournal, runAnalysisAgent } from "../src/agent/analysis-agent.ts";
import { candidatePayload, verifierFor } from "../src/agent/candidate-payload.ts";
import { readNotes } from "../src/agent/context.ts";
import { type LineCandidate, requireBatchLines } from "../src/agent/line-evidence.ts";
import { flashModel, settings, siliconFlow } from "../src/agent/model.ts";
import { archivableReviews, parseReview, reviewBatches } from "../src/agent/release-review.ts";
import { taskContext } from "../src/analysis/execution.ts";
import { sameInput, validateInput } from "../src/analysis/snapshots.ts";
import { load, save } from "../src/analysis/store.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { safeRead } from "../src/tools/project.ts";

const dir = join(import.meta.dirname, "../experiments/npm-p0/days-3-5/live/go-flash");
const historical: Run = JSON.parse(safeRead(dir, "run.json"));
assert(historical.range && historical.proposal?.text && historical.binding.input.agent);
const notes = readNotes(dir, historical.range);
const config = configuration("live", "retest");
const raw = historical.proposal.text;
const original: LineCandidate = JSON.parse(raw);

test("only a new semantic revision changes the verifier, never the reviewed input or model schema", () => {
	const current = configuration("live");
	assert.equal(verifierFor(config), "clauses-8");
	assert.equal(verifierFor(current), "clauses-9");
	assert.deepEqual(
		settings("siliconflow", "prepared", { PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-5" }),
		current,
	);
	const before = validateInput({ ...historical.binding.input, agent: config });
	assert(!sameInput(before, validateInput({ ...before, agent: current })));
	const refs = ["r2", "r4"];
	assert.deepEqual(candidatePayload(current, refs)({}), candidatePayload(config, refs)({}));
});

test("compare reuses all six frozen claims and the verified lookup, without upgrading the original report", async (t) => {
	const network = t.mock.method(globalThis, "fetch", async () => {
		throw new Error("network_forbidden");
	});
	const archive = join(import.meta.dirname, "../experiments/npm-p0", retest.archive);
	const comparison = await replay(archive, retest.analysisId, grants, "compare");
	assert(comparison.claims && comparison.before && comparison.after);
	assert.equal(comparison.originalReplay, "matched");
	assert.deepEqual(comparison.before.changes, []);
	assert.equal(comparison.before.version, "clauses-8");
	assert.equal(comparison.after.version, "clauses-9");
	assert.deepEqual(
		comparison.claims.map((c) => c.before.reason),
		[
			"maintenance_filter",
			"no_breaking_requirement",
			"unbound_behavior_subject",
			"unbound_behavior_subject",
			"no_observable_effect",
			"no_observable_effect",
		],
	);
	assert.deepEqual(
		comparison.claims.map((c) => c.after.reason),
		[
			"unbound_behavior_subject",
			"no_breaking_requirement",
			"unbound_behavior_subject",
			"missing_import_path",
			"no_observable_effect",
			"no_observable_effect",
		],
	);
	assert.equal(comparison.after.changes.length, 1);
	assert.partialDeepStrictEqual(comparison.after.changes[0], {
		changeType: "behavior",
		evidenceLevel: "symbol_only",
		exportName: "inc",
		sourceLocation: { line: 6 },
	});
	assert.equal(comparison.after.independent, false);
	assert.equal(comparison.after.usage.queries.length, 1);
	assert.equal(comparison.after.usage.queries[0].query.exportName, "inc");
	assert(!comparison.after.usage.complete);
	assert.deepEqual(comparison.after.usage.imports, []);
	assert.partialDeepStrictEqual(comparison.after.impact, { kind: "uncertain", reason: "missing_import_path" });
	assert.deepEqual(comparison.after.issues, ["unverified_change"]);
	assert.deepEqual((await replay(archive, retest.analysisId, grants)).changes, []);
	// Even a rehashed but altered old conclusion must stop the comparison before the new policy runs.
	const copy = mkdtempSync(join(tmpdir(), "semantic-comparison-"));
	t.after(() => rmSync(copy, { recursive: true, force: true, maxRetries: 3 }));
	const path = join(copy, "live", retest.analysisId);
	cpSync(join(archive, "live", retest.analysisId), path, { recursive: true });
	const data: Run = JSON.parse(safeRead(path, "run.json"));
	assert(data.report);
	data.report.impact = { kind: "not_found", impactLevel: "none", reason: "no_matching_import" };
	const contents = JSON.stringify(data);
	writeFileSync(join(path, "run.json"), contents);
	const sums = JSON.parse(safeRead(path, "checksums.json"));
	writeFileSync(join(path, "checksums.json"), JSON.stringify({ ...sums, "run.json": hash(contents) }));
	await assert.rejects(replay(copy, retest.analysisId, grants, "compare"), /semantic_mismatch/);
	assert.equal(network.mock.callCount(), 0);
});

test("the frozen failure stays rejected, with a distinct immutable policy for new requests", () => {
	const old = historical.binding.input;
	assert(old.agent);
	assert.deepEqual(parseReview(raw, notes, old.agent).parsed, { kind: "invalid", reason: "invalid_release_review" });
	assert.equal(config.promptVersion, "upgrade-5");
	assert(!sameInput(old, validateInput({ ...old, agent: config })));
	assert.throws(() =>
		settings("siliconflow", "discover", { PA_MODEL_ID: flashModel, PA_PROMPT_VERSION: "upgrade-5" }),
	);
	const batches = reviewBatches(notes, config.maxModelAttempts);
	assert.equal(batches.length, 2);
	assert.deepEqual(
		batches.map((b) => b.releases.reduce((n, r) => n + r.untrustedText.length, 0)),
		[8090, 1284],
	);
	assert(
		batches.every(
			(b) =>
				!b.truncated &&
				b.omitted === 0 &&
				b.releases.length <= 8 &&
				b.releases.reduce((n, r) => n + r.untrustedText.length, 0) <= 8192,
		),
	);
	const all = batches.flatMap((b) => b.releases);
	assert.equal(all.length, 7);
	for (const n of notes) assert.equal(all.find((r) => r.ref === n.ref)?.untrustedText, n.release.rawBody);
	assert.equal(
		all.reduce((n, r) => n + r.untrustedText.length, 0),
		9374,
	);
	// The original all-in-one answer is not valid for either new batch.
	assert.equal(parseReview(JSON.stringify([raw]), notes, config).parsed.kind, "invalid");
});

function sample(...bodies: string[]) {
	return bodies.map((rawBody, i) => ({
		...notes[0],
		ref: `r${i + 1}`,
		release: { ...notes[0].release, releaseId: i + 1, rawBody },
	}));
}
function reply(reviewed: string[], changes: LineCandidate["changes"] = []) {
	return JSON.stringify({ reviewed, changes });
}
test("whole entries, line-encoding costs, empty notes and budgets never grant hidden refs", () => {
	const input = sample(
		"a".repeat(8192),
		"b".repeat(8193),
		" \n",
		"c".repeat(5),
		`d${"\n".repeat(4100)}`,
		"文".repeat(8100),
		'"'.repeat(7000),
	);
	const batches = reviewBatches(input, 4);
	assert.deepEqual(
		batches.map((b) => b.refs),
		[["r1"], ["r4"]],
	);
	assert(batches.every((b) => b.omitted === 5 && b.truncated));
	assert.deepEqual(
		reviewBatches(input, 1).map((b) => b.refs),
		[["r1"]],
	);
	assert.deepEqual(
		reviewBatches(sample(...Array.from({ length: 17 }, () => "short")), 4).map((b) => b.refs.length),
		[8, 8],
	);
	const parsed = parseReview(JSON.stringify([reply(["r1"]), reply(["r4"])]), input, config);
	assert(parsed.truncated && parsed.parsed.kind === "ok");
	for (const replies of [
		[reply(["r1", "r2"]), reply(["r4"])],
		[reply(["r1"]), reply(["r1"])],
		[reply(["r1"])],
		[reply(["r1", "r1"]), reply([])],
		[reply(["r1"]), reply([], original.changes)],
	]) {
		assert.equal(parseReview(JSON.stringify(replies), input, config).parsed.kind, "invalid");
	}
});

test("schema and parser both bind review and citation to the exact batch, without manufacturing coverage", () => {
	const local = compile(requireBatchLines({}, ["r1"]).response_format.json_schema.schema);
	assert(local.check({ reviewed: [], changes: [] }));
	assert(local.check({ reviewed: ["r1"], changes: [original.changes[0]] }));
	assert(!local.check({ reviewed: ["r1", "r1"], changes: [] }));
	assert(!local.check({ reviewed: ["r2"], changes: [] }));
	assert(!local.check({ reviewed: ["r1"], changes: [{ ...original.changes[0], evidenceRef: "r2" }] }));
	const subset = parseReview(JSON.stringify([reply([]), reply([])]), notes, config);
	assert(subset.parsed.kind === "ok");
	assert.deepEqual(subset.parsed.value.reviewed, []);
	assert(!archivableReviews(["private"]));
});

type Wire = {
	tools?: object[];
	messages: { role: string; content: string }[];
	response_format?: { json_schema: { schema: object } };
};
type Payload = { reviewable: string[]; releases: { ref: string; truncated: boolean; lines: [number, string][] }[] };
async function simulate(t: TestContext, submit: (payload: Payload) => string, bodies?: string[], policy = config) {
	const temp = mkdtempSync(join(tmpdir(), "release-review-"));
	t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
	const network = t.mock.method(globalThis, "fetch", async () => {
		throw new Error("network_forbidden");
	});
	const input = validateInput({ ...historical.binding.input, analysisId: retest.analysisId, agent: policy });
	const root = join(temp, "live", input.analysisId);
	mkdirSync(root, { recursive: true });
	save(root, load(dir, input.projectSnapshotRef));
	const page = safeRead(dir, "events.jsonl")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l))
		.find((e) => e.kind === "page");
	const items = bodies
		? bodies.map((body, i) => ({
				id: notes[i].release.releaseId,
				tag_name: notes[i].release.tagName,
				html_url: notes[i].release.releaseUrl,
				draft: false,
				prerelease: false,
				published_at: notes[i].release.publishedAt,
				body,
			}))
		: page.items;
	const requests: Wire[] = [];
	const events: object[] = [];
	const responses: string[] = [];
	let proposed: string | undefined;
	let github = 0;
	const record = await withAgent(
		root,
		async (host) => {
			const task = await host.submitAnalysis(input);
			host.harness.resume();
			await host.harness.waitForTask(task.taskId, context);
			return host.lookupAnalysis(input.ownerId, input.analysisId);
		},
		{
			tools: {
				...permissions(input),
				githubRequest: releasePages(
					async () => {
						github++;
						return Response.json(items);
					},
					(event) => events.push(event),
				),
				observeCandidate: (text) => {
					proposed = text;
				},
				resolveModel: (cfg) =>
					siliconFlow(cfg, "offline-test", async (_url, init) => {
						assert(Buffer.byteLength(String(init?.body)) <= 32768);
						const wire: Wire = JSON.parse(String(init?.body));
						requests.push(wire);
						const user = wire.messages.find((m) => m.role === "user");
						assert(user);
						const data: Payload = JSON.parse(user.content.split("\n").at(-1) ?? "");
						const tool = !!wire.tools && requests.length === 1;
						const content = wire.response_format ? submit(data) : "DONE";
						if (wire.response_format) responses.push(content);
						const delta = tool
							? {
									role: "assistant",
									tool_calls: [
										{
											index: 0,
											id: "lookup",
											type: "function",
											function: {
												name: "find_symbol_usage",
												arguments: JSON.stringify({ packageName: input.packageName, exportName: "diff" }),
											},
										},
									],
								}
							: { role: "assistant", content };
						const frame = { choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }] };
						return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
							headers: { "Content-Type": "text/event-stream" },
						});
					}),
			},
		},
	);
	assert.equal(network.mock.callCount(), 0);
	assert.equal(github, 1);
	assert(record?.journal);
	assert.equal(record.journal.attempts.length, requests.length);
	assert(requests.length <= policy.maxModelAttempts);
	// Disposable replay fixture. Only immutable project metadata comes from the previous run.
	async function replayLocal() {
		assert(record?.journal && proposed);
		const { taskId, execution, journal, report, state, restarts } = record;
		assert(state.outcome);
		const { range, dependency } = journal.facts;
		assert(range && dependency);
		const fixture = {
			binding: { ...historical.binding, input },
			info: historical.info,
			diagnostic: historical.diagnostic,
			taskId: Number(taskId),
			status: state.outcome.status,
			restarts,
			execution,
			journal,
			dependency,
			range,
			report,
			proposal: { text: proposed, digest: hash(proposed) },
		} satisfies Run;
		const sums: Record<string, string> = {};
		for (const ref of [input.projectSnapshotRef, ...range.releases.map((r) => r.snapshotRef)])
			sums[`snapshots/${ref}.json`] = ref;
		for (const [name, data] of [
			["run.json", JSON.stringify(fixture)],
			["events.jsonl", events.map((e) => JSON.stringify(e)).join("\n")],
		]) {
			writeFileSync(join(root, name), data);
			sums[name] = hash(data);
		}
		writeFileSync(join(root, "checksums.json"), JSON.stringify(sums));
		return replay(temp, input.analysisId, grants);
	}
	return { record, journal: record.journal, requests, responses, proposed, replayLocal };
}

test("C12 persists a qualified action through Pi and drops incomplete subjects without new tool requests", async (t) => {
	const policy = settings("siliconflow", "prepared", {
		PA_MODEL_ID: flashModel,
		PA_PROMPT_VERSION: "upgrade-5",
		PA_FLASH_SCHEMA: "semantic-12",
		PA_MAX_TOOLS: "3",
	});
	const first = "The default encoding is now binary, which is a breaking change, but should not affect users";
	const second = "provided you use Reader v7 or newer";
	const { record, requests, journal } = await simulate(
		t,
		(d) =>
			reply(d.reviewable, [
				{ evidenceRef: "r1", line: 1, changeType: "breaking", exportName: null, importPath: null },
				{ evidenceRef: "r1", line: 2, changeType: "breaking", exportName: null, importPath: null },
				{ evidenceRef: "r1", line: 3, changeType: "behavior", exportName: null, importPath: null },
			]),
		[`- ${first}\n${second}\n- Fix \`collect\` returning a duplicate row.`],
		policy,
	);
	assert.equal(record.execution?.verificationVersion, "clauses-12");
	assert.equal(record.state.outcome?.status, "completed", journal.stop);
	assert.equal(requests.length, 2);
	assert(requests[1].response_format && !requests[1].tools);
	assert.match(requests[0].messages[1].content, /只剩 1 次工具调用/);
	assert.equal(record.report?.analysis?.changes.length, 1);
	assert.partialDeepStrictEqual(record.report?.analysis?.changes, [
		{
			evidenceSnippet: first,
			changeType: "breaking",
			evidenceLevel: "insufficient",
			sourceLocation: { line: 1, column: 3 },
			qualification: { line: 2, column: 1, text: second },
		},
	]);
	assert(journal.issues.includes("unverified_change"));
	assert.equal(record.report?.impact.kind, "uncertain");
});

test("C11 records a confirmed unnamed action through Pi without guessing a path or requesting another tool", async (t) => {
	const policy = settings("siliconflow", "prepared", {
		PA_MODEL_ID: flashModel,
		PA_PROMPT_VERSION: "upgrade-5",
		PA_FLASH_SCHEMA: "semantic-11",
		PA_MAX_TOOLS: "3",
	});
	const { record, requests, journal } = await simulate(
		t,
		(d) =>
			reply(d.reviewable, [
				{ evidenceRef: "r1", line: 2, changeType: "behavior", exportName: null, importPath: null },
			]),
		["### Fixes\n- Include `duration` in the playback event"],
		policy,
	);
	assert.equal(record.execution?.verificationVersion, "clauses-11");
	assert.equal(record.state.outcome?.status, "completed", journal.stop);
	assert.equal(requests.length, 2);
	assert.match(requests[0].messages[1].content, /只剩 1 次工具调用/);
	assert(requests[1].response_format && !requests[1].tools);
	assert.equal(record.report?.analysis?.changeSource, "verified_candidate");
	assert.partialDeepStrictEqual(record.report?.analysis?.changes, [
		{ changeType: "behavior", evidenceLevel: "insufficient", sourceLocation: { line: 2, column: 3 } },
	]);
	assert.equal(record.report?.impact.kind, "uncertain");
});

test("C10 records independent facts in Pi Durable without attributing them to a rejected response", async (t) => {
	const policy = settings("siliconflow", "prepared", {
		PA_MODEL_ID: flashModel,
		PA_PROMPT_VERSION: "upgrade-5",
		PA_FLASH_SCHEMA: "semantic-10",
		PA_MAX_TOOLS: "3",
	});
	const { record, journal, requests, proposed } = await simulate(
		t,
		(d) =>
			reply(d.reviewable, [
				{ evidenceRef: "r1", line: 1, changeType: "breaking", exportName: "readPacket", importPath: null },
			]),
		["- Added input validation to `readPacket()`."],
		policy,
	);
	assert.equal(record.execution?.verificationVersion, "clauses-10");
	assert.equal(record.state.outcome?.status, "completed", journal.stop);
	assert.equal(requests.length, 2);
	assert.match(requests[0].messages[0].content, /可观察变化用 behavior/);
	assert.match(requests[0].messages[1].content, /只剩 1 次工具调用/);
	assert(requests[1].response_format && !requests[1].tools);
	assert(proposed?.includes("breaking"));
	assert(journal.issues.includes("unverified_change") && journal.issues.includes("omitted_change"));
	assert(journal.issues.includes("independent_symbol_evidence") && journal.issues.includes("missing_usage_query"));
	assert.equal(record.report?.analysis?.changeSource, "independent_symbols");
	assert.partialDeepStrictEqual(record.report?.analysis?.changes, [
		{ exportName: "readPacket", changeType: "behavior", evidenceLevel: "symbol_only" },
	]);
	assert.equal(record.report?.impact.kind, "uncertain");
});

test("seven real releases, simulated per-batch answers, one SQLite task with a shared budget", async (t) => {
	const { record, journal, requests, responses, proposed, replayLocal } = await simulate(t, (data) =>
		reply(
			data.reviewable,
			original.changes.filter((c) => data.reviewable.includes(c.evidenceRef)),
		),
	);
	assert.equal(record.state.outcome?.status, "completed", journal.stop);
	assert.equal(record.execution?.verificationVersion, "clauses-8");
	assert.equal(journal.preparation.length, 2);
	assert.equal(journal.calls.length, 1);
	assert.deepEqual(
		journal.attempts.map((a) => a.number),
		[1, 2, 3, 4],
	);
	assert.equal(journal.runs, 1);
	assert.equal(responses.length, 2);
	assert(proposed && archivableReviews(JSON.parse(proposed)));
	assert.deepEqual(JSON.parse(proposed), responses);
	const parsed = parseReview(proposed, notes, config);
	assert(parsed.parsed.kind === "ok");
	assert.equal(parsed.parsed.value.changes.length, 5);
	assert.equal(journal.coverage?.complete, true);
	assert(!journal.issues.includes("missing_release_review"));
	assert(!journal.issues.includes("release_context_truncated"));
	assert.equal(record.report?.impact.kind, "uncertain");
	for (const [index, wire] of requests.entries()) {
		const user = wire.messages.find((m) => m.role === "user");
		assert(user);
		const data: Payload = JSON.parse(user.content.split("\n").at(-1) ?? "");
		assert.deepEqual(data.reviewable, journal.attempts[index].injected.reviewable);
		assert.equal(journal.attempts[index].injected.submission, !!wire.response_format);
		assert.deepEqual(
			data.reviewable,
			data.releases.map((r) => r.ref),
		);
		for (const release of data.releases) {
			assert(!release.truncated);
			const note = notes.find((n) => n.ref === release.ref);
			assert.deepEqual(
				release.lines.map(([, s]) => s),
				note?.release.rawBody?.split(/\r\n?|\n/),
			);
		}
		if (index % 2 === 0) {
			assert(wire.tools?.length);
			continue;
		}
		assert(!wire.tools);
		assert.deepEqual(
			wire.messages.map((m) => m.role),
			["system", "user"],
		);
		assert.deepEqual(
			wire.response_format?.json_schema.schema,
			requireBatchLines({}, data.reviewable).response_format.json_schema.schema,
		);
	}
	assert.equal((await replayLocal()).status, "matched");
	journal.attempts[1].injected.reviewable = ["r7"];
	await assert.rejects(replayLocal(), /deep-equal/);
});

test("a cross-batch declaration stops before the next paid turn even if the adapter ignores the schema", async (t) => {
	const { record, journal, requests, replayLocal } = await simulate(t, () => raw);
	assert.equal(requests.length, 2);
	assert.equal(journal.stop, "invalid_release_review");
	assert(!record.report);
	const result = await replayLocal();
	assert.equal(result.status, "rejected");
	assert.equal(result.rejected?.length, original.changes.length);
	assert(result.rejected?.some((c) => c.quote));
});

test("no complete notes means no model request", async (t) => {
	const { journal, requests, record } = await simulate(t, () => assert.fail(), ["x".repeat(8193)]);
	assert.equal(requests.length, 0);
	assert.equal(journal.stop, "context_limit");
	assert(!record.report);
});

test("a restart needs one remaining submission per batch and cannot reset spent reservations", async () => {
	const input = validateInput({ ...historical.binding.input, agent: config });
	const ctx = taskContext(dir, input, permissions(input));
	assert(historical.journal && historical.range);
	const journal = newJournal(ctx);
	journal.facts = structuredClone(historical.journal.facts);
	journal.attempts = structuredClone(historical.journal.attempts);
	journal.runs = 1;
	let requests = 0;
	const runtime = siliconFlow(config, "offline-test", async (_url, init) => {
		requests++;
		const wire: Wire = JSON.parse(String(init?.body));
		assert(wire.response_format && !wire.tools);
		const delta = { role: "assistant", content: reply([]) };
		const frame = { choices: [{ index: 0, delta, finish_reason: "stop" }] };
		return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, {
			headers: { "Content-Type": "text/event-stream" },
		});
	});
	const execute = () =>
		runAnalysisAgent({
			config,
			context: ctx,
			journal,
			runtime,
			persist: async () => {},
			source: { kind: "offline", refs: notes.map((n) => n.snapshotRef) },
		});
	await assert.rejects(execute(), /model_budget_exhausted/);
	assert.equal(requests, 0);
	journal.attempts.pop();
	const interrupted = journal.attempts[1];
	interrupted.status = interrupted.settlement = "reserved";
	const answer = await execute();
	assert(answer && parseReview(answer, notes, config).parsed.kind === "ok");
	assert.equal(requests, 2);
	assert.equal(journal.runs, 2);
	assert.equal(journal.attempts.length, 4);
	assert.equal(journal.attempts[2].retryOf, interrupted.attemptId);
	assert.equal(journal.attempts[2].retryReason, "interrupted_request");
});

test("unreviewable notes remain visible as gaps and cannot produce a safe conclusion", async (t) => {
	const { record, journal } = await simulate(t, (d) => reply(d.reviewable), ["x".repeat(9000), "Docs only."]);
	assert.deepEqual(journal.coverage?.missing, ["r1"]);
	assert(journal.issues.includes("release_context_truncated"));
	assert.equal(record.report?.impact.kind, "uncertain");
});

test("live retest replays offline with identical source, distinct task, complete reviews and no accepted changes", async (t) => {
	const network = t.mock.method(globalThis, "fetch", async () => {
		throw new Error("network_forbidden");
	});
	const archive = join(import.meta.dirname, "../experiments/npm-p0", retest.archive);
	const path = join(archive, "live", retest.analysisId);
	assert.equal(hash(safeRead(dir, "checksums.json")), retest.baselineDigest);
	const result = await replay(archive, retest.analysisId, grants);
	assert.equal(result.status, "matched");
	assert.deepEqual(result.issues, ["unverified_change"]);
	assert.equal(result.impact?.kind, "uncertain");
	assert.deepEqual(result.changes, []);
	assert.deepEqual(result.locations, []);
	const run: Run = JSON.parse(safeRead(path, "run.json"));
	assert(run.range && run.journal && run.proposal?.text);
	assert.deepEqual(run.binding, {
		...historical.binding,
		input: { ...historical.binding.input, analysisId: retest.analysisId, agent: config },
	});
	assert.deepEqual(run.range.coverage, historical.range?.coverage);
	const current = readNotes(path, run.range);
	assert.equal(current.length, notes.length);
	for (const [i, n] of current.entries()) {
		assert.equal(n.version, notes[i].version);
		assert.deepEqual(n.release, { ...notes[i].release, collectedAt: n.release.collectedAt });
	}
	const { parsed, truncated } = parseReview(run.proposal.text, current, config);
	assert(!truncated && parsed.kind === "ok");
	assert.deepEqual(
		parsed.value.reviewed,
		notes.map((n) => n.ref),
	);
	assert.equal(parsed.value.changes.length, 6);
	assert.equal(run.journal.coverage?.complete, true);
	const events = safeRead(path, "events.jsonl")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
	assert.equal(events.filter((e) => e.kind === "github_get" || e.kind === "source").length, 0);
	assert.equal(events.filter((e) => e.kind === "page" && e.origin === "archived_page").length, 1);
	const sends = events.filter((e) => e.kind === "provider_send");
	assert.deepEqual(
		sends.map((e) => e.turn),
		["tools", "submit", "tools", "submit"],
	);
	assert.equal(run.journal.attempts.length, sends.length);
	assert(run.journal.attempts.every((a) => a.httpStatus === 200 && a.usage && a.settlement === "settled"));
	assert(sends.reduce((total, e) => total + e.reserveMicroCny, 0) <= 600000);
	assert.equal(network.mock.callCount(), 0);
});
