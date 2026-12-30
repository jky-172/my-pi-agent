// Test annotation integrity and leakage protection without model output or actual reviewer decisions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyHistory } from "../scripts/holdout/exclude.ts";
import { agree, parseReview } from "../scripts/holdout/reviews.ts";
import { loadInputs } from "../scripts/holdout/select.ts";

const { items, samples } = loadInputs();
const fixture = {
	...items[0],
	id: "test",
	packageName: "palette",
	release: {
		...items[0].release,
		rawBody: "### Changes\r\n\r\n- Removed red from palette/ui\r\n  2. Deprecated blue\r\n- Updated docs",
	},
};

test("two reviews meet only at whole-line, exact target agreement", () => {
	const a = parseReview(fixture, "test 3:removal:red:palette/ui 4:deprecation:blue | APIs");
	const b = parseReview(fixture, "test 3:removal:red:palette/ui 4:removal:blue | ambiguous action");
	const result = agree(a, b);
	assert.equal(result.targets.length, 1);
	assert.deepEqual(result.targets[0], {
		releaseId: fixture.release.releaseId,
		line: 3,
		column: 3,
		exportName: "red",
		importPath: "palette/ui",
		evidenceLevel: "path_verified",
		changeType: "removal",
	});
	assert.deepEqual(result.pending, [{ releaseId: fixture.release.releaseId, line: 4, column: 6 }]);
	assert.equal(agree(a, parseReview(fixture, "test - | none")).pending.length, 2);
	assert.equal(agree(a, parseReview(fixture, "test 3:? | uncertain")).targets.length, 0);
	assert.equal(agree(a, a).pending.length, 0);
});

test("invalid labels cannot select absent evidence, use a different subject or duplicate a target", () => {
	for (const note of [
		"2:behavior",
		"27:breaking",
		"3:removal:green",
		"3:removal:red:red",
		"3:other",
		"3:removal 3:removal",
		"3:? 3:removal",
	])
		assert.throws(() => parseReview(fixture, `test ${note} | mismatch`));
	assert.throws(() => parseReview(fixture, "wrong - | other sample"));
});

test("the 200 public projections contain no labels, usage, old IDs or repeated owners", () => {
	const previous = verifyHistory();
	assert.equal(samples.length, 200);
	assert.equal(new Set(items.map((e) => e.repository.toLowerCase().split("/")[0])).size, 200);
	for (const [i, s] of samples.entries()) {
		const { release, packageName, repository, provenance } = items[i];
		assert(!previous.repositories.includes(repository.toLowerCase()));
		assert(!previous.packages.includes(packageName.toLowerCase()));
		assert(!previous.releaseIds.includes(release.releaseId));
		assert(!previous.rawBodySha256.includes(provenance.bodyHash));
		assert.deepEqual(Object.keys(s.evidence).sort(), [
			"installedVersion",
			"packageName",
			"queries",
			"releases",
			"repository",
			"targetVersion",
		]);
		assert.deepEqual(s.evidence.queries, []);
		assert.equal(s.cohort, "public");
		assert.equal(s.evidence.releases.length, 1);
		assert.deepEqual(s.evidence.releases[0].release, release);
	}
});
