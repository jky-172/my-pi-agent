import assert from "node:assert/strict";
import { test } from "node:test";
import type { blind } from "../scripts/npm-p0/week3-fields/audit.ts";
import { replay } from "../scripts/npm-p0/week3-fields/replay.ts";
import { root } from "../scripts/npm-p0/week3-fields/source.ts";
import { safeRead } from "../src/tools/project.ts";

test("rebuild the frozen signed comparison and keep development and challenge denominators separate", async () => {
	const { groups, independent, pending, controlDisagreements } = await replay();
	assert.deepEqual([independent, pending, controlDisagreements], [0, 0, []]);
	assert.deepEqual(
		[
			groups.originals.answers,
			groups.controls.answers,
			groups.originals.eligibleConflicts,
			groups.originals.affectedProjects,
		],
		[12, 6, 4, 4],
	);
	assert.deepEqual(
		groups.originals.results.map((r) => [r.eligible.falseBlocks.numerator, r.eligible.conflict.shown]),
		[
			[2, 2],
			[2, 2],
			[0, 3],
			[1, 1],
		],
	);
	assert.equal(groups.original.eligibleConflicts, 0);
	assert.equal(groups.detail.eligibleConflicts, 4);
	assert.equal(groups.controls.eligibleConflicts, 3);
});

test("record both the justified and spurious reasons, the counter scope error and the missed count without tuning the seal", () => {
	const rows: Awaited<ReturnType<typeof blind>>["predictions"] = JSON.parse(safeRead(root, "decisions.json"));
	function decision(ticket: string) {
		const r = rows.find((r) => r.ticket === ticket);
		assert(r);
		return r;
	}
	const multi = decision("31AE3F").result;
	assert.deepEqual(
		multi.evidence.filter((e) => e.status === "conflict").map((e) => [e.code, e.ids, e.observed]),
		[
			["binding_count", [1], 1],
			["member_chain", [3], [["CookieJar"]]],
		],
	);
	const hidden = decision("B8189D");
	assert.deepEqual(hidden.choice.ids, [1, 2, 3]);
	assert.equal(hidden.result.evidence.find((e) => e.code === "binding_count")?.observed, 4);
	const miss = decision("673EE9").result;
	assert.equal(miss.fields, "consistent");
	assert(!miss.evidence.some((e) => e.code === "binding_count"));
	const rejected = decision("3D54FE");
	assert.equal(rejected.accepted, false);
	assert.deepEqual(
		rejected.result.inherited.remaining.map((f) => f.code),
		["binding_denied"],
	);
});
