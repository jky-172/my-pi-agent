// Jelly's CLI diagnostics are location evidence only, with no access to the execution oracle.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJelly, replayJelly } from "../scripts/npm-p0/week3/jelly.ts";

test("isolated CLI and a fresh local scan recover three checked call starts, including a test", () => {
	const rows = replayJelly();
	assert.deepEqual(
		rows.map((r) => [r.projectId, r.scanned, r.jelly.warnings]),
		[
			["js-wacz", 10, 8],
			["setup-go", 17, 12],
		],
	);
	const checked = [
		{ file: "index.js", line: 222, column: 28 },
		{ file: "index.test.js", line: 241, column: 27 },
		{ file: "src/installer.ts", line: 399, column: 22 },
	];
	for (const key of ["jelly", "local"] as const) {
		assert.deepEqual(
			rows.flatMap((r) => r[key].knownHits),
			checked,
		);
		assert.deepEqual(
			rows.flatMap((r) => r[key].knownMisses),
			[],
		);
		assert.deepEqual(
			rows.flatMap((r) => r[key].unreviewed),
			[],
		);
		assert(rows.every((r) => r[key].elapsedMs > 0 && r[key].peakKiB > 0));
	}
});

test("parser rejects cross-project patterns, missing files, truncated logs and incomplete analysis", () => {
	const log = `Analyzing module demo@1.0.0:a.ts (1)
Analysis errors: 0, warnings: 2
Pattern #demo: call <pkg>.fn matches /case/client/a.ts:11:5:11:16 (confidence: high)
Matches: 1 (patterns: 1)`;
	const parse = (text: string) => parseJelly(text, "demo", "call <pkg>.fn", ["a.ts"]);
	assert.deepEqual(parse(log), { calls: [{ file: "a.ts", line: 11, column: 5 }], warnings: 2 });
	assert.throws(() => parse(log.replace("#demo", "#other")), /jelly_pattern_scope/);
	assert.throws(() => parse(log.replace("<pkg>", "<pkg/sub>")), /jelly_pattern_scope/);
	assert.throws(() => parse(log.replace("client/a.ts", "client/b.ts")), /jelly_pattern_scope/);
	assert.throws(() => parse(log.replace("0:a.ts", "0:b.ts")), /jelly_file_set/);
	assert.throws(() => parse(log.replace("Matches: 1", "Matches: 2")), /jelly_match_count/);
	assert.throws(() => parse(log.replace("errors: 0", "errors: 1")), /jelly_analysis_error/);
});
