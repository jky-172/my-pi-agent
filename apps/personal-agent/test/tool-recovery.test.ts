// Independent replay of v1 failure and v2 supplemental-call diagnostics without a model endpoint.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fauxToolCall, fauxAssistantMessage as reply } from "@earendil-works/pi-ai";
import { describe, evidence, retestReview } from "../scripts/npm-p0/comparison.ts";
import { base } from "../scripts/npm-p0/inputs.ts";
import { configuration, grants } from "../scripts/npm-p0/projects.ts";
import { verifyStatic } from "../scripts/npm-p0/static.ts";
import { reviewLocations, startReview } from "../src/agent/location-review.ts";
import { scriptedModel } from "../src/agent/model.ts";

const parent = join(base, "days-6-8");
const dir = join(base, "tool-recovery");
test("original rejected review stays immutable and the five injected faults replay offline", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const r = await retestReview("unused", parent, dir, grants, "simulate");
	assert.equal(r.before.stop, "invalid_tool");
	assert.equal(r.before.final, null);
	assert.equal(network.mock.callCount(), 0);
});
test("the sealed retest replays without network and the single paid grant stays closed", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const r = await retestReview("unused", parent, dir, grants, "verify");
	assert.equal(r.before.final, null);
	assert.equal(r.before.stop, "invalid_tool");
	await assert.rejects(retestReview("unused", parent, dir, grants, "live"), /paid_run_closed/);
	assert.equal(network.mock.callCount(), 0);
});
test("verify the actual Pi turn, slot and reason before trusting an archived refusal", async () => {
	const { results } = await verifyStatic(parent, "study", grants);
	const a = results.find((v) => v.api);
	assert(a);
	const input = evidence(a);
	const config = configuration("faux");
	config.maxToolCalls = 3;
	const state = startReview(a.ctx, "standalone", "fixture", config);
	const item = input.pool.ranked.find((l) => l.kind === "call");
	assert(item);
	const q = {
		packageName: input.pool.packageName,
		exportName: item.members[0] ?? item.exportName,
		importPath: item.entry,
	};
	const answer = reply(JSON.stringify({ ids: a.locations.top }));
	const batch = reply([fauxToolCall("find_call_usage", q), fauxToolCall("find_call_usage", q)], {
		stopReason: "toolUse",
	});
	await reviewLocations(input, state, a.ctx, scriptedModel([answer, batch, answer]), async () => {});
	assert.deepEqual(describe(a, state).final, a.locations.top);
	const refused = state.denied?.[0];
	assert(refused);
	for (const change of [
		{ slotsBefore: 1 },
		{ ordinal: 0 },
		{ argumentDigest: "0".repeat(64) },
		{ reason: "execution_failed" as const },
	]) {
		assert.throws(() => describe(a, { ...state, denied: [{ ...refused, ...change }] }));
	}
	assert.throws(() => describe(a, { ...state, denied: [] }));
	assert.throws(() =>
		describe(a, { ...state, turns: state.turns?.map((r) => ({ ...r, promptDigest: "0".repeat(64) })) }),
	);
});
