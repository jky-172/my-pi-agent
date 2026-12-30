// Only the two public npm artifacts and historical semver notes are inputs to this replay.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { base } from "../scripts/npm-p0/inputs.ts";
import { pythonUpstream } from "../scripts/npm-p0/python-upstream.ts";
import { readRelease } from "../src/tools/fetch-release-range.ts";

const locked = {
	resolved: "https://registry.npmjs.org/semver/-/semver-7.6.0.tgz",
	integrity: "sha512-EnwXhrlwXMk9gKu5/flx5sv/an57AkRplG3hTK68W7FRDN+k+OWBj65M7719OkA82XLBxrcX0KSHj+X5COhOVg==",
};
const target = {
	resolved: "https://registry.npmjs.org/semver/-/semver-7.7.1.tgz",
	integrity: "sha512-hlq8tAfn0m/61p4BVRcPzIGr6LKiMwo4VM6dGi6pt4qcRkmNzTcWq6eCEjEh+qXjkMDvPlOFFSGwQjoEa6gyMA==",
};

test("setup-python binds both npm artifacts to the corresponding lock without running their code", (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network access"));
	const { before, after } = pythonUpstream(locked, target);
	for (const [artifact, expected, version] of [
		[before, locked, "7.6.0"],
		[after, target, "7.7.1"],
	] as const) {
		assert.equal(artifact.ref.role, "locked");
		assert.equal(artifact.ref.version, version);
		assert.equal(artifact.ref.tarball, expected.resolved);
		assert.equal(artifact.ref.integrity, expected.integrity);
		assert(artifact.files.has("index.js"));
	}
	assert.notEqual(before.ref.sha256, after.ref.sha256);
	assert.equal(network.mock.callCount(), 0);
});

test("neither a swapped lock nor a changed registry URL can authenticate a package", () => {
	assert.throws(() => pythonUpstream(target, locked), /lock_integrity/);
	assert.throws(() => pythonUpstream(locked, locked), /lock_integrity/);
	const resolved = "https://example.invalid/semver.tgz";
	assert.throws(() => pythonUpstream({ ...locked, resolved }, target), /lock_origin/);
	assert.throws(() => pythonUpstream(locked, { ...target, resolved }), /lock_origin/);
});

test("the historical page yields only (7.6.0, 7.7.1] and citations preserve physical line numbers", () => {
	const { release } = pythonUpstream(locked, target);
	assert.deepEqual(release.versions, ["7.6.1", "7.6.2", "7.6.3", "7.7.0", "7.7.1"]);
	assert.deepEqual(
		release.refs.map((r) => r.releaseId),
		[154614816, 154971053, 165737023, 197413072, 198201386],
	);
	assert.equal(release.coverage.records, 29);
	assert.equal(release.coverage.outside, 24);
	assert.equal(release.coverage.versionHistory, "unverified");
	assert.equal(release.coverage.requests, 0);
	assert.equal(release.source.kind, "archived_page");
	assert.equal(release.source.pageSha256, "a34e4d5d64669420f8d70abc7a7eafa4082c7334c3017282845267687071ccd9");
	for (const { version, releaseId, snapshotRef } of release.refs) {
		const note = readRelease(join(base, release.source.directory), snapshotRef);
		assert.equal(note.release.releaseId, releaseId);
		assert.equal(note.release.tagName, `v${version}`);
		const lines = release.lines.filter((l) => l.ref === snapshotRef);
		const body = note.release.rawBody?.split("\n");
		assert(body && lines.length > 0);
		assert.deepEqual(
			lines.map((l) => l.text),
			body.filter((line) => line.trim()),
		);
		for (const line of lines) {
			assert.equal(line.version, version);
			assert.equal(line.text, body[line.line - 1]);
		}
	}
	assert(release.lines.some((l) => l.version === "7.6.1" && l.line === 11 && l.text.includes("uninstall")));
	assert(release.lines.some((l) => l.version === "7.7.0" && l.line === 5 && l.text.includes("diff: fix prerelease")));
});
