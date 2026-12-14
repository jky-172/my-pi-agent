// Score the preserved public response, including failures and malformed evidence, without a provider.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadInputs, replayQuality, score } from "../scripts/score-extraction.ts";

test("score both historical requests against the independent upstream review", async () => {
	const inputs = await loadInputs();
	const { history, replay, review, simulation } = replayQuality(inputs);
	assert.deepEqual(
		simulation.verification.map((r) => [r.version, r.checked.summary.hits, r.impact.kind]),
		[
			["rules-1", 8, "uncertain"],
			["rules-2", 10, "uncertain"],
		],
	);
	assert.partialDeepStrictEqual(replay[1].rules.summary, {
		output: 11,
		hits: 10,
		wrongLevel: 0,
		extra: 1,
		missed: 0,
		falsePath: 0,
	});
	assert.deepEqual(review.levels, { insufficient: 8, symbol_only: 2, path_verified: 0 });
	assert.equal(review.pending.length, 1);
	assert.equal(review.pending[0].line, 8);
	assert(review.excluded.some((x) => x.releaseId === 404917083 && x.line === 6));
	const [cut, empty] = history;
	assert.equal(cut.reason, "output_truncated");
	assert.equal(cut.httpStatus, 200);
	assert.equal(cut.raw, null);
	assert.equal(cut.checked, null);
	assert.equal(cut.coverage, null);
	assert.equal(cut.structureValid, false);
	assert.equal(empty.structureValid, true);
	assert.equal(empty.coverage?.complete, false);
	assert.deepEqual(empty.coverage?.reviewed, ["r1"]);
	assert.deepEqual(empty.coverage?.missing, ["r2", "r3", "r4", "r5"]);
	assert.deepEqual(empty.coverage?.omitted, ["r2", "r4"]);
	assert.equal(empty.coverage?.outcome, "uncovered");
	assert.deepEqual(
		empty.issues?.filter((x) => x === "omitted_change"),
		["omitted_change", "omitted_change"],
	);
	for (const row of history) {
		assert.equal(row.extractorVersion, "rules-1");
		assert.partialDeepStrictEqual(row.rules.summary, {
			output: 10,
			hits: 9,
			missed: 1,
			extra: 1,
			wrongLevel: 1,
			falsePath: 0,
			emptyReleases: 3,
		});
		assert.deepEqual(
			row.rules.rows.filter((x) => x.difference !== "match").map((x) => [x.releaseId, x.line, x.difference]),
			[
				[416260671, 7, "wrong_level"],
				[416260671, 16, "missed"],
				[404917083, 6, "extra"],
			],
		);
	}
	for (const row of [empty, replay[1]]) {
		for (const output of [row.raw, row.checked]) {
			assert.partialDeepStrictEqual(output?.summary, {
				output: 0,
				hits: 0,
				missed: 10,
				extra: 0,
				wrongLevel: 0,
				falsePath: 0,
				emptyReleases: 5,
			});
			assert.equal(output?.rows.length, 10);
		}
	}
	assert.equal(replay[0].raw, null);
	assert.deepEqual(replay[1].raw, empty.raw);
	assert.deepEqual(replay[1].checked, empty.checked);
});

test("reject drift in either request, the review or release identities before scoring", async () => {
	for (const field of ["hash", "id", "ref", "snapshot", "review", "line", "duplicate", "pair", "unrelated"]) {
		const data = await loadInputs();
		const second = data.runs[1];
		switch (field) {
			case "hash":
				data.runs[0].sample.snapshotHash = "0".repeat(64);
				break;
			case "id":
				second.sample.releases[3].releaseId++;
				break;
			case "ref":
				second.sample.releases[1].ref = "r1";
				break;
			case "snapshot":
				second.sample.releases[0].snapshotRef = "1".repeat(64);
				break;
			case "review":
				data.review.releaseIds.reverse();
				break;
			case "line":
				data.review.items[0].line = 10000;
				break;
			case "duplicate":
				data.review.items.push(data.review.items[0]);
				break;
			case "pair":
				second.C = null;
				break;
			case "unrelated":
				assert(second.C);
				second.C.changes.push(second.A.changes[0]);
				break;
		}
		assert.throws(() => replayQuality(data), field);
	}
});

test("one complete quote matches once, ambiguous, unlocated and pending items stay separate", async () => {
	const data = await loadInputs();
	const inputs = data.evidence.releases;
	const r = inputs[1];
	const quote = (release: typeof r, line: number) => ({
		releaseId: release.release.releaseId,
		evidenceRef: release.ref,
		changeType: "behavior" as const,
		evidenceSnippet: release.release.rawBody?.split("\r\n")[line - 1].slice(2) ?? "",
		exportName: null,
		importPath: null,
	});
	const claim = { ...quote(r, 7), exportName: "$", importPath: "execa" };
	const result = score(data, {
		kind: "raw",
		changes: [
			claim,
			claim,
			quote(inputs[2], 8),
			{ ...claim, evidenceSnippet: "now" },
			{ ...claim, evidenceSnippet: "invented" },
			{ ...claim, evidenceRef: "r4" },
		],
	});
	assert.partialDeepStrictEqual(result.summary, {
		output: 6,
		hits: 1,
		missed: 9,
		extra: 0,
		wrongLevel: 1,
		falsePath: 1,
		duplicate: 1,
		ambiguous: 1,
		unlocated: 2,
		pending: 1,
	});
	assert.deepEqual(
		result.exceptions.map((x) => x.reason),
		["duplicate", "pending", "ambiguous", "unlocated", "unlocated"],
	);
	const first = data.runs[0].A.changes[0];
	const bad = score(data, { kind: "classified", changes: [{ ...first, sourceLocation: { line: 5, column: 4 } }] });
	assert.equal(bad.summary.unlocated, 1);
	assert.equal(bad.summary.hits, 0);
});
