// Exercise the repair against the six original static cases with HTTP and TCP disabled.
import assert from "node:assert/strict";
import { Socket } from "node:net";
import { test } from "node:test";
import { digest } from "../scripts/npm-p0/week3/cases.ts";
import { type StaticCase, staticBatch } from "../scripts/npm-p0/week3/static.ts";
import { supplement } from "../scripts/npm-p0/week3-live/ranking.ts";
import { queryCalls } from "../scripts/npm-p0/week3-repair/lookup.ts";
import { upstreams } from "../src/tools/protocol.ts";

function original(item: StaticCase, ids: number[]) {
	return supplement(item, {
		ids: [],
		find_call_usage: ids,
		decision: "unknown",
		cause: "insufficient",
		file: "",
		line: 0,
		signature: "",
		explanation: "",
	});
}

function calls(item: StaticCase) {
	return item.details.ranked.flatMap((s, i) => (s.kind === "call" ? [i + 1] : []));
}

test("sealed third-week call queries", async (t) => {
	const block = () => {
		throw new Error("network_denied");
	};
	const http = t.mock.method(globalThis, "fetch", block);
	const tcp = t.mock.method(Socket.prototype, "connect", block);
	const cases = staticBatch("verify");
	const [glob, go, checkout, python, node, stale] = cases;
	const [call] = calls(node);

	await t.test("all six accept an empty selection and keep the old glob and semver results", () => {
		for (const item of cases) assert.deepEqual(queryCalls(item, []), []);
		for (const item of [glob, go, python]) {
			const selectors = calls(item);
			assert(selectors.length);
			assert.deepEqual(queryCalls(item, [selectors[0]]), original(item, [selectors[0]]));
		}
		const three = calls(go).slice(0, 3);
		assert.equal(three.length, 3);
		assert.deepEqual(queryCalls(go, three), original(go, three));
	});

	await t.test("resolve an aliased uuid call to the original export without granting repository access", () => {
		assert.throws(() => original(node, [call]), /upstream_denied/);
		const results = queryCalls(node, [call]);
		assert.equal(results.length, 1);
		const [result] = results;
		assert.deepEqual(result.query, { packageName: "uuid", exportName: "v4", importPath: "uuid" });
		assert.equal(result.attempt, 2);
		assert.equal(result.reused, false);
		const bound = node.details.ranked.filter((s) => s.localName === "uuidv4" && s.entry === "uuid");
		assert.deepEqual(
			bound.map((s) => s.kind),
			["import", "call"],
		);
		assert.deepEqual(
			result.ids,
			bound.map((s) => s.id),
		);
		result.ids.length = 0;
		assert.deepEqual(
			queryCalls(node, [call])[0].ids,
			bound.map((s) => s.id),
		);
		assert.throws(() => original(node, [call]), /upstream_denied/);
		assert(!upstreams.some((u) => u.packageName === "uuid"));
	});

	await t.test("reject excess, duplicate-symbol, non-call and out-of-range selectors", () => {
		assert.throws(() => queryCalls(go, calls(go).slice(0, 4)), /tool_budget_exhausted/);
		assert.throws(() => queryCalls(node, [call, call]), /duplicate_symbol/);
		const duplicate = calls(glob);
		assert.equal(duplicate.length, 2);
		assert.throws(() => queryCalls(glob, duplicate), /duplicate_symbol/);
		for (const n of [-1, 0, 0.5, Number.NaN, 1, 3])
			assert.throws(() => queryCalls(node, [n]), /invalid_call_selector/);
		for (const item of [checkout, stale]) assert.throws(() => queryCalls(item, [1]), /invalid_call_selector/);
	});

	await t.test("recompute the grant before every lookup, even for an empty selection", () => {
		const original = queryCalls(node, [call]);
		const mutations: ((c: StaticCase) => void)[] = [
			(c) => {
				c.info.caseId = "setup-go";
			},
			(c) => {
				c.info.repo = "fork/setup-node";
			},
			(c) => {
				c.info.upstream = "fork/uuid";
			},
			(c) => {
				c.info.packageName = "glob";
			},
			(c) => {
				c.info.to = "12.0.0";
			},
			(c) => {
				c.info.sourceDigest = go.info.sourceDigest;
			},
			(c) => {
				c.task.files[0].source += "\n";
			},
			(c) => {
				c.task.plan.package = "semver";
			},
			(c) => {
				c.evidence.pool = go.evidence.pool;
			},
			(c) => {
				c.rows[1].sites.reverse();
			},
			(c) => {
				c.details.ranked[call - 1].exportName = "v7";
				c.evidence.pool = digest(c.details.ranked);
			},
		];
		for (const mutate of mutations) {
			const forged = structuredClone(node);
			mutate(forged);
			for (const selectors of [[], [call]])
				assert.throws(() => queryCalls(forged, selectors), /scope_denied|mismatch/);
		}
		assert.deepEqual(queryCalls(node, [call]), original);
	});
	assert.equal(http.mock.callCount(), 0);
	assert.equal(tcp.mock.callCount(), 0);
});
