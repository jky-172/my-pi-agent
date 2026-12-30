// Exercise group leakage and the answer-free 24-slot handoff independently of the scorer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyScreen } from "../scripts/npm-p0/week3/screen.ts";
import { type Coordinate, groupUpgrades, pendingSlots } from "../scripts/npm-p0/week3/screen-groups.ts";

const empty = { repositories: new Set<string>(), packages: new Set<string>() };

function sample(id: string): Coordinate {
	return {
		id,
		repo: `client/${id}`,
		upstream: `upstream/${id}`,
		package: `lib-${id}`,
		from: "1.2.3",
		to: "2.0.0",
		exposure: "metadata",
	};
}

test("a late cross-role edge contaminates all connected candidates, even through a renamed migration", () => {
	const rows: Coordinate[] = [
		{ ...sample("a"), exposure: "known" },
		sample("b"),
		{ ...sample("c"), migration: "rebrand" },
		{ ...sample("d"), upstream: "UPSTREAM/B" },
		{ ...sample("e"), package: "lib-a" },
		{ ...sample("f"), repo: "CLIENT/D", migration: "rebrand" },
		{ ...sample("g"), repo: "UPSTREAM/E", upstream: "CLIENT/C" },
		sample("h"),
	];
	const grouping = groupUpgrades(rows, empty);
	assert.deepEqual(
		grouping.map((g) => g.group),
		["a", "a", "a", "a", "a", "a", "a", "h"],
	);
	assert.deepEqual(
		grouping.map((g) => g.developmentOnly),
		[true, true, true, true, true, true, true, false],
	);
	const pending = pendingSlots(rows, grouping);
	assert.equal(pending.slots[0].candidate?.id, "h");
	assert.equal(pending.vacancies, 23);
	assert.equal(pending.slots[23].candidate, null);
});

test("historical sources contaminate both roles and package aliases. Unknown IDs and duplicates fail", () => {
	const rows = [sample("a"), sample("b"), sample("c"), sample("d")];
	const groups = groupUpgrades(rows, {
		repositories: new Set(["upstream/a", "client/b"]),
		packages: new Set(["lib-c"]),
	});
	assert.deepEqual(
		groups.map((g) => g.reasons),
		[["prior_upstream"], ["prior_client"], ["prior_package"], []],
	);
	assert.throws(() => groupUpgrades([...rows, rows[0]], empty), /duplicate_id/);
	assert.throws(() => pendingSlots([rows[3], rows[3]], groups), /duplicate_candidate/);
	assert.throws(() => pendingSlots([sample("e")], groups), /unknown_group/);
});

test("a title-only migration overlap prevents the whole group from filling slots", () => {
	const rows = [sample("a"), { ...sample("b"), upstream: "upstream/a" }, sample("c")];
	const groups = groupUpgrades(rows, { ...empty, searchIds: new Set(["a"]) });
	assert.deepEqual(groups[0].reasons, ["development_search"]);
	assert.equal(groups[1].developmentOnly, true);
	const pending = pendingSlots(rows, groups);
	assert.equal(pending.filled, 1);
	assert.equal(pending.slots[0].candidate?.id, "c");
});

test("a full roster retains at most three rows per upstream in registration order", () => {
	const rows = Array.from({ length: 36 }, (_, i) => ({ ...sample(String(i)), upstream: `lib/${Math.floor(i / 4)}` }));
	const pending = pendingSlots(rows, groupUpgrades(rows, empty));
	assert.equal(pending.filled, 24);
	assert.equal(pending.missingLibraries, 0);
	assert.equal(pending.vacancies, 0);
	assert.equal(pending.slots[3].candidate?.id, "4");
	assert.equal(pending.slots[23].candidate?.id, "30");
	assert.deepEqual(Object.values(pending.libraries), Array(8).fill(3));
});

test("pinned title and metadata projections reproduce the whole handoff with the network disabled", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network"));
	const s = verifyScreen();
	assert.equal(s.queries, 16);
	assert.equal(s.retrieved, 80);
	assert.equal(s.distinct, s.retrieved);
	assert.equal(s.screenedOut, 69);
	assert.equal(
		Object.values(s.reasons).reduce((sum, n) => sum + n, 0),
		s.retrieved,
	);
	assert.equal(s.newPending, 11);
	assert.equal(s.inheritedPending, 0);
	assert.deepEqual(s.suspended, ["npm-candidate-001"]);
	assert.equal(s.history.repositories, 1343);
	assert.equal(s.pending, 11);
	assert.equal(s.libraries, 7);
	assert.equal(s.missingLibraries, 1);
	assert.equal(s.vacancies, 13);
	assert.equal(s.frozen, false);
	assert.equal(s.signed, 0);
	assert.equal(network.mock.callCount(), 0);
});
