// Post-seal review points are used only here, never for prediction or model input.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { compareClients } from "../scripts/npm-p0/comparison.ts";
import { base, prior } from "../scripts/npm-p0/inputs.ts";
import { grants, hash } from "../scripts/npm-p0/projects.ts";
import { verifyStatic } from "../scripts/npm-p0/static.ts";
import { safeRead } from "../src/tools/project.ts";

const archive = join(base, "days-6-8");
function copy(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "api-check-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	cpSync(archive, dir, { recursive: true });
	return dir;
}

test("minimal old-pipeline counterexample: no target notes or JS text despite a JS manifest", async () => {
	const p = await prior("js-public", grants);
	assert.equal(p.release.refs.length, 0);
	assert(p.release.coverage.gaps.includes("missing_target"));
	assert.deepEqual(p.project.files, []);
	assert(p.source?.files["index.js"]);
});
test("fresh binding reproduces known sites separately from incremental JS coverage and old choices", async (t) => {
	const deny = t.mock.method(globalThis, "fetch", () => assert.fail("network"));
	const {
		results: [js, go, excerpt],
	} = await verifyStatic(archive, "study", grants);
	assert.equal(js.api?.entries[0].changes[0].kind, "default_unavailable");
	assert.deepEqual(
		js.locations.ranked.filter((l) => l.kind !== "member").map((l) => [l.file, l.line, l.kind]),
		[
			["index.js", 9, "import"],
			["index.js", 222, "call"],
			["index.test.js", 9, "import"],
			["index.test.js", 241, "call"],
		],
	);
	assert.equal(js.locations.baseline.tsIds.length, 0);
	assert.equal(js.locations.baseline.addedJs.length, 6);
	assert.equal(go.locations.baseline.tsFiles, 14);
	assert.equal(go.locations.baseline.addedJs.length, 0);
	assert.deepEqual(
		go.locations.baseline.queries.map((q) => [
			q.query.exportName,
			q.old.length,
			q.calls.map((id) => go.locations.ranked.find((l) => l.id === id)?.line),
		]),
		[
			["coerce", 0, [399]],
			["diff", 0, []],
			["inc", 0, []],
			["Range", 0, []],
			["prerelease", 0, [478]],
		],
	);
	assert(go.locations.gaps.includes("tsconfig_alias"));
	assert.deepEqual(
		excerpt.locations.ranked.map((l) => [l.kind, l.exportName]),
		[["import", "parse"]],
	);
	assert(excerpt.locations.gaps.includes("excerpt"));
	const rows = await compareClients("unused", archive, "study", grants, "verify");
	assert.equal(rows[1].review?.stop, "invalid_tool");
	assert.equal(rows[1].review?.final, null);
	assert.equal(deny.mock.callCount(), 0);
});
test("revoked grant and corrupt source stop offline reconstruction", async (t) => {
	const dir = copy(t);
	await assert.rejects(verifyStatic(dir, "study", []), /grant_revoked/);
	const [{ source }] = JSON.parse(safeRead(dir, "inputs.json"));
	writeFileSync(join(dir, "snapshots", `${source}.json`), "{}");
	await assert.rejects(verifyStatic(dir, "study", grants), /digest mismatch/);
});
test("a fabricated site fails even after both public checksum tables have been rewritten", async (t) => {
	const dir = copy(t);
	const path = "locations.json";
	const value = JSON.parse(safeRead(dir, path));
	const loc = value.projects[0].ranked[0];
	loc.line += 13;
	loc.evidenceRef = `${loc.snapshot}/${loc.file}#L${loc.line}C${loc.column}`;
	writeFileSync(join(dir, path), JSON.stringify(value));
	for (const name of ["seal.json", "checksums.json"]) {
		const table = JSON.parse(safeRead(dir, name));
		table[path] = hash(safeRead(dir, path));
		if (name === "checksums.json") table["seal.json"] = hash(safeRead(dir, "seal.json"));
		writeFileSync(join(dir, name), JSON.stringify(table));
	}
	await assert.rejects(verifyStatic(dir, "study", grants), /location_mismatch/);
});
test("a rehashed valid-looking query answer must match the reconstructed bindings", async (t) => {
	const dir = copy(t);
	const name = "api-study-live-setup-go.json";
	const data = JSON.parse(safeRead(dir, name));
	data.state.queries[0].ids = data.state.queries[1].ids;
	writeFileSync(join(dir, name), JSON.stringify(data));
	const sums = JSON.parse(safeRead(dir, "checksums.json"));
	sums[name] = hash(safeRead(dir, name));
	writeFileSync(join(dir, "checksums.json"), JSON.stringify(sums));
	await assert.rejects(compareClients("unused", dir, "study", grants, "verify"), /query_mismatch/);
});
