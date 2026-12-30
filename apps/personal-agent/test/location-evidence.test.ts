// Exercise the citation protocol and its offline replay with a fresh scripted Pi model per run.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fauxToolCall, getCurrentTools, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import {
	evidencePayload,
	evidenceReview,
	evidenceView,
	explainLocations,
	readChoices,
	reviewDigest,
} from "../src/agent/location-evidence.ts";
import { type ReviewState, reviewLocations, startReview } from "../src/agent/location-review.ts";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { distinctSites, rank, scanClient } from "../src/analysis/call-index.ts";
import type { ToolContext } from "../src/tools/protocol.ts";

const release = { ref: "c".repeat(64), version: "1.1.0", line: 9, text: "Handle missing inputs in draw()." };
const source = 'import * as api from "example-sdk";\napi.a();\napi.b();\napi.draw();\napi.extra();';

function setup(t: TestContext, code = source) {
	t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const packageName = "example-sdk";
	const projectId = "test";
	const snapshot = "a".repeat(64);
	const parent = "b".repeat(64);
	const target = "2.0.0";
	const ctx: ToolContext = {
		input: { projectId, packageName, ownerId: "demo", targetVersion: target, projectSnapshotRef: parent },
		directory: "unused",
		authorize: () => true,
	};
	const scan = scanClient(packageName, { snapshot, files: [{ file: "a.mjs", source: code }], gaps: [] });
	const { ranked } = rank(scan, []);
	const pool = { packageName, projectId, snapshot, parent, ranked, gaps: scan.gaps };
	const input = evidenceReview({ pool, changes: [], locked: "1.0.0", target }, [release]);
	const state = startReview(ctx, "test", "seal", settings("faux", "prepared", {}));
	const sites = distinctSites(ranked);
	const choices = sites.slice(0, 3).map(({ id }) => ({ id, reason: "binding", release: null }));
	const first = reply(JSON.stringify({ choices }));
	const query = { packageName, exportName: "draw" };
	const tool = reply([fauxToolCall("find_call_usage", query)], { stopReason: "toolUse" });
	return { ctx, input, state, pool, first, choices, query, tool, sites };
}

test("a lookup reveals a hidden production call, and replay restores the cited public line without a network", async (t) => {
	const { ctx, state, input, pool, first, choices, sites, tool } = setup(t);
	assert.equal(pool.ranked.length, 9);
	const hidden = sites[3];
	assert.equal(hidden.kind, "call");
	assert.equal(hidden.line, 4);
	const pick = { id: hidden.id, reason: "release_mention", release: { ref: "r1", line: 9 } };
	const final = reply(JSON.stringify({ choices: [pick, ...choices.slice(1)] }));
	const view = evidenceView(input, state, Date.now());
	assert(!view.prompt.includes(hidden.id));
	assert(!view.prompt.includes("a.mjs"));
	assert(!view.prompt.includes(release.ref));
	const payload = evidencePayload(view, { tools: ["fake"], tool_choice: "auto" });
	assert.equal(payload.response_format.json_schema.strict, true);
	assert(!Object.hasOwn(payload, "tools"));
	assert(!Object.hasOwn(payload, "tool_choice"));
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			first,
			({ messages }) => {
				assert.equal(getCurrentTools(messages).length, 1);
				return tool;
			},
			final,
		]),
		async () => {},
	);
	const result = explainLocations(input, ctx, state);
	assert.equal(result.kind, "model");
	assert.equal(result.sites[0].id, hidden.id);
	assert.deepEqual(result.sites[0].release, release);
	assert.match(result.sites[0].explanation, /生产代码中的调用 api\.draw/);
	assert.deepEqual(result, explainLocations(input, ctx, JSON.parse(JSON.stringify(state))));
	assert.equal(state.queries[0].ids.length, 2);
	assert.equal(state.replies?.length, 2);

	function reject(edit: (copy: ReviewState) => void) {
		const copy = structuredClone(state);
		edit(copy);
		assert.throws(() => explainLocations(input, ctx, copy));
	}
	reject((copy) => {
		copy.queries[0].ids.pop();
	});
	reject((copy) => {
		copy.queries[0].query.exportName = "a";
	});
	reject((copy) => {
		assert(copy.turns);
		copy.turns[1].canQuery = false;
	});
	reject((copy) => {
		assert(copy.turns);
		copy.turns[0].promptDigest = "e".repeat(64);
	});
	reject((copy) => {
		copy.final?.reverse();
	});
	reject((copy) => {
		assert(copy.turns && copy.replies);
		const submission = copy.replies[1];
		submission.text = submission.text.replace('"line":9', '"line":8');
		copy.turns[2].replyDigest = reviewDigest(submission.text);
	});
	ctx.authorize = () => false;
	assert.throws(() => explainLocations(input, ctx, state), /denied/);
	assert.throws(() => explainLocations(input, ctx), /denied/);
});

test("one source line has one slot, and an unrelated call cannot displace a package change", async (t) => {
	const { ctx, input, pool, first, state } = setup(t, 'import api from "example-sdk"; api.draw(); api.other();');
	const sites = distinctSites(pool.ranked);
	assert.equal(sites.length, 1);
	assert.equal(sites[0].kind, "call");
	assert.equal(pool.ranked.length, 5);
	await reviewLocations(input, state, ctx, scriptedModel([first, first]), async () => {});
	assert.equal(explainLocations(input, ctx, state).sites.length, 1);
	assert.deepEqual(
		state.turns?.map((t) => t.canQuery),
		[false, false],
	);
	const duplicated = { ...sites[0], file: "other.mjs" };
	assert.equal(distinctSites([...pool.ranked, duplicated]).length, 2);
	const removed = { ...pool.ranked[0], risk: "default_unavailable" };
	assert.equal(distinctSites([removed, ...pool.ranked])[0], removed);
	const delta = { entry: "example-sdk", kind: removed.risk, mode: "import", exportName: "default" };
	const adjusted = { ...pool, ranked: pool.ranked.map((r) => ({ ...r, risk: removed.risk })) };
	const upgraded = evidenceReview({ ...input, changes: [delta], pool: adjusted }, []);
	assert.equal(explainLocations(upgraded, ctx).sites[0].reason, "package_change");
	const view = evidenceView(upgraded, state, Date.now());
	const choice = { id: sites[0].id, reason: "package_change", release: null };
	assert.match(readChoices(view, JSON.stringify({ choices: [choice] })).sites[0].explanation, /default_unavailable/);
	assert.throws(() => evidenceReview({ ...upgraded, changes: [{ ...delta, entry: "example-sdk/other" }] }, []));
});

test("the model cannot guess a hidden ID, repeat a line or turn a lexical match into a release fact", (t) => {
	const { input, state, choices, sites } = setup(t);
	const view = evidenceView(input, state, Date.now());
	for (const patch of [
		{ id: sites[3].id },
		{ id: sites[2].id },
		{ reason: "package_change" },
		{ reason: "release_mention", release: { ref: "r1", line: 9 } },
		{ reason: "binding", release: { ref: "r1", line: 9 } },
		{ file: "other.js" },
		{ impact: "regression" },
		{ version: "2.1.0" },
	]) {
		assert.throws(() =>
			readChoices(view, JSON.stringify({ choices: [choices[0], { ...choices[1], ...patch }, choices[2]] })),
		);
	}
	assert.throws(() => evidenceReview(input, [release, release]), /ambiguous/);
	assert.throws(() => evidenceReview(input, [{ ...release, version: "2.0.1" }]), /range/);
	assert.throws(() => evidenceReview(input, [{ ...release, line: 0 }]), /invalid/);
	assert.throws(() => evidenceReview(input, [{ ...release, text: "one\ntwo" }]), /invalid/);
	const bad = structuredClone(input);
	bad.pool.ranked[0].id = "e".repeat(24);
	assert.throws(() => evidenceReview(bad, []), /invalid_site/);
});

test("an untrusted marker, account, URL, substring, or excluded line cannot supply a citation", (t) => {
	const { input, state, sites } = setup(t, 'import {draw as display} from "example-sdk"; display();');
	const submission = JSON.stringify({
		choices: [{ id: sites[0].id, reason: "release_mention", release: { ref: "r1", line: release.line } }],
	});
	for (const text of ["redraw", "_draw2", "display()", "@draw", "https://invalid.example/draw", "draw".repeat(900)]) {
		const revised = evidenceReview(input, [{ ...release, text }]);
		assert.throws(() => readChoices(evidenceView(revised, state, Date.now()), submission), /unsupported_citation/);
	}
	assert.deepEqual(readChoices(evidenceView(input, state, Date.now()), submission).sites[0].release, release);
});

test("a rejected tool closes supplemental lookups and invalid output falls back without leaking text", async (t) => {
	const { input, first, state, ctx, query } = setup(t);
	const bad = reply([fauxToolCall("find_call_usage", { ...query, root: "never-persist" })], { stopReason: "toolUse" });
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			first,
			bad,
			({ messages }) => {
				assert.equal(getCurrentTools(messages).length, 0);
				return reply('{"impact":"never-persist"}');
			},
		]),
		async () => {},
	);
	assert.equal(state.queries.length, 0);
	assert.equal(state.denied?.length, 1);
	assert(!JSON.stringify(state).includes("never-persist"));
	const review = explainLocations(input, ctx, state);
	assert.equal(review.kind, "static");
	assert.equal(review.reason, "invalid_choice");
	assert.deepEqual(review.sites, explainLocations(input, ctx).sites);
});

test("a restart verifies the previous projection and preserves a debited unknown attempt", async (t) => {
	const { ctx, state, input, first } = setup(t);
	let sent = 0;
	await assert.rejects(
		reviewLocations(
			input,
			state,
			ctx,
			scriptedModel([
				() => {
					sent++;
					return first;
				},
			]),
			async () => {
				ctx.authorize = () => false;
			},
		),
		/denied/,
	);
	assert.equal(sent, 0);
	ctx.authorize = () => true;
	const changed = evidenceReview(input, [{ ...release, text: "different" }]);
	await assert.rejects(
		reviewLocations(changed, state, ctx, scriptedModel([]), async () => {}),
		/prompt/,
	);
	await reviewLocations(input, state, ctx, scriptedModel([first, first]), async () => {});
	assert.deepEqual(
		state.journal.attempts.map((t) => t.status),
		["unknown", "stop", "stop"],
	);
	assert.equal(explainLocations(input, ctx, state).kind, "model");
	await reviewLocations(input, state, ctx, scriptedModel([]), async () => assert.fail("duplicate send"));
});

test("a provider timeout keeps the static shortlist and reports the unresolved debit", async (t) => {
	const { ctx, state, input, first } = setup(t);
	state.config.requestTimeoutMs = 5;
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			async () => {
				await delay(60);
				return first;
			},
		]),
		async () => {},
	);
	assert.equal(state.journal.attempts[0].settlement, "unknown");
	assert.equal(explainLocations(input, ctx, state).reason, "timeout");
	assert.deepEqual(explainLocations(input, ctx, state).sites, explainLocations(input, ctx).sites);
});

test("missing budget or an expired review cannot begin a provider request", async (t) => {
	const { ctx, input } = setup(t);
	for (const reason of ["model_budget_exhausted", "timeout"]) {
		const state = startReview(ctx, "test", "seal", settings("faux", "prepared", {}));
		if (reason === "timeout") state.deadline = Date.now() - 1;
		else state.config.maxModelAttempts = 1;
		await reviewLocations(input, state, ctx, scriptedModel([]), async () => {});
		assert.equal(state.journal.attempts.length, 0);
		const result = explainLocations(input, ctx, state);
		assert.equal(result.reason, reason);
		assert.deepEqual(result.sites, explainLocations(input, ctx).sites);
	}
});

test("a provider error returns the static shortlist without persisting the transport error", async (t) => {
	const { ctx, input, state } = setup(t);
	await reviewLocations(
		input,
		state,
		ctx,
		scriptedModel([
			() => {
				throw new Error("secret-transport");
			},
		]),
		async () => {},
	);
	assert.equal(explainLocations(input, ctx, state).reason, "model_error");
	assert(!JSON.stringify(state).includes("secret-transport"));
});

test("only indexed symbols are retained and any denial disables tools on the next request", async (t) => {
	const { ctx, input, state, query, first } = setup(t);
	const missing = reply([fauxToolCall("find_call_usage", { ...query, exportName: "neverPersist" })], {
		stopReason: "toolUse",
	});
	await reviewLocations(input, state, ctx, scriptedModel([first, missing, first]), async () => {});
	assert.equal(explainLocations(input, ctx, state).kind, "model");
	assert.equal(state.queries.length, 0);
	assert.equal(state.denied?.length, 1);
	assert.equal(state.turns?.at(-1)?.canQuery, false);
	assert(!JSON.stringify(state).includes("neverPersist"));
});
