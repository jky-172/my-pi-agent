// Entirely offline. A child exits without closing SQLite at a published Durable checkpoint.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Grant, grants, hash, permissions } from "../scripts/npm-p0/projects.ts";
import { replay } from "../scripts/npm-p0/recompute.ts";
import { type Options, run } from "../scripts/npm-p0/session.ts";
import { taskContext } from "../src/analysis/execution.ts";
import { snapshotPath } from "../src/analysis/store.ts";
import { withAgent } from "../src/runtime/startup.ts";
import { createUsageSearch } from "../src/tools/find-symbol-usage.ts";

const manifest = JSON.stringify({ dependencies: { semver: "^1.2.0" } });
const lock = JSON.stringify({ lockfileVersion: 2, packages: { "node_modules/semver": { version: "1.2.3" } } });
const grant: Grant = {
	projectId: "study",
	repo: "study/demo",
	kind: "project",
	sha: "a".repeat(40),
	packageName: "semver",
	targetVersion: "1.4.0",
	manifest: hash(manifest),
	lock: hash(lock),
};
const files = {
	"package.json": manifest,
	"package-lock.json": lock,
	"a.ts": 'import * as s from "semver";',
	"b.js": "ignored",
};
function zip(commit = grant.sha) {
	return execFileSync("python", ["-I", join(import.meta.dirname, "npm-p0-zip.py")], {
		input: JSON.stringify({ files, commit }),
	});
}
function page(id: number, v: string) {
	return {
		id,
		tag_name: v,
		html_url: `https://github.com/npm/node-semver/releases/tag/${v}`,
		published_at: "2026-01-02T00:00:00Z",
		body: "Public note",
		draft: false,
		prerelease: false,
	};
}
function options(root: string): Options {
	return {
		id: "test",
		root,
		archive: join(root, "archive"),
		start: { projectId: grant.projectId, mode: "faux" },
		allowed: [grant],
		request: async (url) => {
			if (String(url).startsWith("https://codeload.github.com/")) return new Response(new Uint8Array(zip()));
			if (String(url).endsWith("page=1"))
				return Response.json([page(2, "v1.4.0"), page(3, "v1.2.3")], { headers: { Link: '<unused>; rel="next"' } });
			assert(String(url).endsWith("page=2"));
			return Response.json([page(1, "1.3.0")]);
		},
	};
}
function temp(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "npm-run-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	return options(root);
}
async function offline(): Promise<Response> {
	throw new Error("network_forbidden");
}
const [child, root, point] = process.argv.slice(2);
if (child === "crash") {
	await run({
		...options(root),
		onTrace: (e) => {
			if (point === "release" ? e.kind === "committed" && e.phase === "load_releases" : e.point === "reserved")
				process.exit(73);
		},
	});
	process.exit(74);
}
for (const stop of ["release", "reserved"]) {
	test(`SQLite restart after ${stop}`, async (t) => {
		const o = temp(t);
		const worker = spawnSync(process.execPath, ["--conditions=source", import.meta.filename, "crash", o.root, stop], {
			encoding: "utf8",
			timeout: 60000,
		});
		assert.equal(worker.status, 73, worker.stderr);
		const directory = join(o.root, "task-test");
		const saved = await withAgent(directory, (host) => host.lookupAnalysis("demo", o.id));
		assert(saved?.execution);
		const request = t.mock.fn(offline);
		const resume = { ...o, start: undefined, request };
		await assert.rejects(run({ ...resume, allowed: [] }), /grant_revoked/);
		const result = await run(resume);
		assert.deepEqual(result.binding.input, saved.input);
		assert.equal(result.execution?.deadline, saved.execution.deadline);
		assert.deepEqual(result.execution?.allowedTools, saved.execution.allowedTools);
		assert.equal(result.taskId, saved.taskId);
		// Durable clears consecutive restarts on progress. Compare the two processes' executions.
		assert(saved.evidence.some((e) => e.kind === "load_releases"));
		assert.equal(result.journal?.preparation.length, 2);
		assert.notEqual(result.journal?.attempts.at(-1)?.executionId, saved.journal?.preparation[1].executionId);
		assert.deepEqual(
			result.journal?.attempts.map((a) => a.status),
			stop === "reserved" ? ["unknown", "stop"] : ["stop"],
		);
		if (stop === "reserved") {
			assert.equal(saved.restarts, 1);
			assert.equal(saved.journal?.attempts[0].status, "reserved");
			assert.equal(result.journal?.attempts[0].settlement, "unknown");
			assert.equal(result.journal?.attempts[1].retryOf, saved.journal?.attempts[0].attemptId);
		}
		assert.equal(result.range?.coverage.pagesFetched, 2);
		assert.deepEqual(
			result.range?.releases.map((r) => r.releaseId),
			[1, 2],
		);
		assert.equal((await replay(o.archive, o.id, o.allowed)).status, "matched");
		assert.equal(request.mock.callCount(), 0);
	});
}
test("commit origin, locked version, namespace coverage, idempotency and immutable restart", async (t) => {
	const o = temp(t);
	await assert.rejects(run({ ...o, request: async () => new Response(new Uint8Array(zip("b".repeat(40)))) }));
	const first = await run(o);
	assert.equal(first.dependency?.installedVersion, "1.2.3");
	const request = t.mock.fn(offline);
	assert.deepEqual((await run({ ...o, request })).report, first.report);
	assert.deepEqual((await run({ ...o, start: undefined, request })).report, first.report);
	for (const change of [{ sha: "c".repeat(40) }, { targetVersion: "2.0.0" }]) {
		await assert.rejects(run({ ...o, request, allowed: [{ ...grant, ...change }] }), /grant_revoked_or_changed/);
	}
	await assert.rejects(run({ ...o, request, start: { projectId: grant.projectId, mode: "live" } }), /model_conflict/);
	const dir = join(o.root, "task-test");
	const { input } = first.binding;
	const search = createUsageSearch(taskContext(dir, input, permissions(input)));
	const query = await search.findSymbolUsage({ packageName: "semver", exportName: "parse" });
	assert(
		query.kind === "ok" && query.coverage.status === "incomplete" && query.coverage.gaps.includes("namespace_import"),
	);
	assert.equal(query.matches.length, 0);
	assert(first.range);
	writeFileSync(snapshotPath(dir, first.range.releases[0].snapshotRef), "tampered");
	await assert.rejects(run({ ...o, start: undefined, request }), /digest mismatch/);
	assert.equal(request.mock.callCount(), 0);
});
test("D09 parse hit in excerpt cannot supply a path absent from release evidence", async (t) => {
	const o = temp(t);
	const result = await run({ ...o, allowed: grants, start: { projectId: "pi", mode: "faux" }, request: offline });
	const { input } = result.binding;
	const diagnostic = await createUsageSearch(
		taskContext(join(o.root, "task-test"), input, permissions(input)),
	).findSymbolUsage({ packageName: input.packageName, exportName: "parse" });
	assert(diagnostic.kind === "ok" && diagnostic.matches.length === 1 && diagnostic.coverage.gaps.includes("excerpt"));
	assert.equal(result.journal?.calls.length, 0);
	assert.equal(result.report?.impact.kind, "uncertain");
	assert.equal(result.report?.analysis?.locations.length, 0);
	assert.equal((await replay(o.archive, o.id, grants)).status, "matched");
});
test("zero-network replay detects changed raw body, proposal, report and rehashed semantic errors", async (t) => {
	const o = temp(t);
	const result = await run(o);
	const network = t.mock.method(globalThis, "fetch", offline);
	assert.equal((await replay(o.archive, o.id, o.allowed)).status, "matched");
	assert(result.range);
	for (const item of ["body", "quote", "report", "semantic", "version"]) {
		const folder = join(o.root, item);
		cpSync(o.archive, folder, { recursive: true });
		const dir = join(folder, "faux", o.id);
		if (item === "body") writeFileSync(snapshotPath(dir, result.range.releases[0].snapshotRef), "{}");
		else {
			const file = join(dir, "run.json");
			const value = JSON.parse(readFileSync(file, "utf8"));
			if (item === "quote") value.proposal.text = value.proposal.text.replace("r1", "r8");
			else if (item === "version") value.execution.verificationVersion = "clauses-1";
			else value.report.impact.reason = "exact_match";
			writeFileSync(file, JSON.stringify(value));
			if (item === "semantic" || item === "version") {
				const path = join(dir, "checksums.json");
				const sums = JSON.parse(readFileSync(path, "utf8"));
				sums["run.json"] = hash(readFileSync(file));
				writeFileSync(path, JSON.stringify(sums));
			}
		}
		await assert.rejects(
			replay(folder, o.id, o.allowed),
			item === "semantic" ? /semantic_mismatch/ : item === "version" ? /clauses/ : /digest/,
		);
	}
	assert.equal(network.mock.callCount(), 0);
});
for (const status of [200, 429]) {
	test(`real task distinguishes missing target and rate limit ${status}`, async (t) => {
		const o = temp(t);
		const result = await run({
			...o,
			request: async (url, init) =>
				String(url).includes("codeload") ? o.request(url, init) : Response.json([], { status }),
		});
		if (status === 429) {
			assert.equal(result.journal?.stop, "rate_limited");
			assert.equal(result.journal.attempts.length, 0);
		} else assert(result.range?.coverage.gaps.includes("missing_target"));
	});
}

test("public archives re-evaluate without GitHub or provider I/O, including both real indexing gaps", async (t) => {
	const network = t.mock.method(globalThis, "fetch", offline);
	const archive = join(import.meta.dirname, "../experiments/npm-p0/days-3-5");
	const live = await replay(archive, "go-flash", grants);
	assert.equal(live.status, "rejected");
	assert.equal(live.stop, "invalid_release_review");
	assert.deepEqual(live.truncated, ["r1", "r2", "r5"]);
	assert.equal(live.rejected?.length, 5);
	assert.equal(live.queries?.length, 3);
	assert.equal(live.report, null);
	for (const [id, expected, gap, symbol] of [
		["go-public", "7.5.4", "namespace_import", "inc"],
		["js-public", "8.1.0", "no_typescript_sources", "glob"],
	] as const) {
		const dir = join(archive, "faux", id);
		const { binding, range } = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
		const result = await replay(archive, id, grants);
		assert.equal(result.status, "matched");
		assert.equal(result.installedVersion, expected);
		assert.equal(range.coverage.versionHistory, "unverified");
		if (id === "go-public") assert.equal(range.releases.at(-1).releaseId, 218049589);
		else assert(range.coverage.gaps.includes("missing_target"));
		const { input } = binding;
		const q = await createUsageSearch(taskContext(dir, input, permissions(input))).findSymbolUsage({
			packageName: input.packageName,
			exportName: symbol,
		});
		assert(q.kind === "ok" && q.coverage.status === "incomplete" && q.coverage.gaps.includes(gap));
	}
	assert.equal(network.mock.callCount(), 0);
});
