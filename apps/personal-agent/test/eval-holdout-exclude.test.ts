// Keep the pre-200 exclusion list verifiable without access to download caches or labels.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { normalizedBodySha256, verifyHistory } from "../scripts/holdout/exclude.ts";

test("the frozen sampling frame covers screened projects, prior candidate queues, aliases and release texts", () => {
	const history = verifyHistory();
	const { repositories, packages, releaseIds, rawBodySha256 } = history;
	assert.equal(repositories.length, 398);
	assert.equal(packages.length, 128);
	assert.equal(releaseIds.length, 270);
	for (const names of [repositories, packages, rawBodySha256, history.normalizedBodySha256]) {
		assert.equal(names.length, new Set(names).size);
		assert.deepEqual(names, names.map((s) => s.toLowerCase()).sort());
	}
	assert.equal(new Set(releaseIds).size, releaseIds.length);
	for (const repo of [
		"synthetic/example-sdk",
		"badlogic/pi-mono",
		"eemeli/yaml",
		"enixcoda/github-code-review-notifier",
		"che-incubator/chectl",
		"nock/nock",
		"nuxt/consola",
		"unjs/consola",
		"bitinn/node-fetch",
		"node-fetch/node-fetch",
		"sindresorhus/is-stream",
		"driskell/log-courier",
		"react-hookz/web",
	])
		assert(repositories.includes(repo), repo);
	assert(packages.includes("@urql/core") && packages.includes("yaml") && packages.includes("@react-hookz/web"));
	const rows: { packageName: string; release: { releaseId: number; repository: string; rawBody: string } }[] =
		JSON.parse(readFileSync(new URL("../experiments/flash-lines/public/inputs.json", import.meta.url), "utf8"));
	for (const { packageName, release } of rows) {
		assert(repositories.includes(release.repository.toLowerCase()));
		assert(packages.includes(packageName.toLowerCase()));
		assert(releaseIds.includes(release.releaseId));
		assert(rawBodySha256.includes(createHash("sha256").update(release.rawBody).digest("hex")));
		assert(history.normalizedBodySha256.includes(normalizedBodySha256(release.rawBody)));
	}
});

test("template hashing blocks attribution and version edits without dropping the action or negation", () => {
	const canonical = normalizedBodySha256("Require Node 16.");
	assert.equal(
		normalizedBodySha256("### v1.2.3\r\n* REQUIRE Node 22.1.0 ([#718](https://example.invalid/pr)) by @dev"),
		canonical,
	);
	assert.equal(normalizedBodySha256("- Require Node 20. a27c6db8"), canonical);
	assert.notEqual(normalizedBodySha256("- Do not require Node 18."), canonical);
	assert.notEqual(normalizedBodySha256("- Support Node 18."), canonical);
});
