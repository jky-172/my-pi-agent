// Rebuild observations from a local journal, verifying both pre-reference checkpoints.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decide, type Trial } from "./decision.ts";

type Row = {
	id: string;
	phase: string;
	command: string[];
	elapsedMs: number;
	exit: number;
	log: string;
	sha256: string;
};
type Snapshot = {
	sha: string;
	parents: string[];
	files: Record<string, string>;
	version: string;
	locked: Record<string, string>;
};
type Plan = {
	inputs: { A: Snapshot; B: Snapshot };
	commands: Record<string, string[]>;
	primary: string;
	order: string[];
};
type Check = Row & { text: string };
const archive = join(import.meta.dirname, "../../experiments/npm-p0/days-1-2");
const phases = ["install", "tree", "load", "call", "test", "probe"];

export function replay(dir = archive) {
	const previous = join(dir, "failed-install");
	const repeat = join(dir, "repeat");
	const result = verify(dir);
	const earlier = existsSync(previous) ? verify(previous).verdict : undefined;
	const repeated = existsSync(repeat);
	if (repeated) assert.deepEqual(verify(repeat), result, "fresh experiment differs");
	return { ...result, earlier, repeated };
}

function verify(dir: string) {
	const verified = new Set<string>();
	const hashes: Record<string, string> = JSON.parse(readFileSync(join(dir, "checksums.json"), "utf8"));
	function read(name: string) {
		const path = join(dir, name);
		assert(lstatSync(path).isFile(), name);
		const data = readFileSync(path);
		assert.equal(sha(data), hashes[name], `checksum: ${name}`);
		verified.add(name);
		return data.toString("utf8");
	}
	assert(lstatSync(join(dir, "logs")).isDirectory());
	for (const subdir of ["failed-install", "repeat"]) {
		if (existsSync(join(dir, subdir)) || Object.hasOwn(hashes, `${subdir}/checksums.json`)) {
			assert(lstatSync(join(dir, subdir)).isDirectory());
			read(`${subdir}/checksums.json`);
		}
	}
	if (existsSync(join(dir, "candidates.jsonl")) || Object.hasOwn(hashes, "candidates.jsonl")) read("candidates.jsonl");
	const manifest: { package: string; target: string; snapshots: Record<string, string> } = JSON.parse(
		read("manifest.json"),
	);
	const plan: Plan = JSON.parse(read("plan.json"));
	const { A, B } = plan.inputs;
	assert.deepEqual(plan.order, ["A1", "B1", "A2", "B2"]);
	assert.equal(plan.primary, "load");
	assert.deepEqual(B.parents, [A.sha]);
	assert.equal(B.version, manifest.target);
	assert.deepEqual(changes(A.files, B.files), ["package-lock.json", "package.json"]);
	const journal = read("runs.jsonl");
	const lines = journal.trimEnd().split("\n");
	const rows: Row[] = lines.map((line) => JSON.parse(line));
	let cursor = 0;
	function take(id: string, phase: string): Check {
		const row = rows[cursor++];
		assert.equal(row.id, id);
		assert.equal(row.phase, phase);
		assert.deepEqual(row.command, ["node", ...plan.commands[phase]]);
		assert(Number.isInteger(row.exit) && Number.isInteger(row.elapsedMs) && row.elapsedMs >= 0);
		assert.equal(row.log, `logs/${id}-${phase}.txt`);
		assert.equal(row.sha256, hashes[row.log]);
		return { ...row, text: read(row.log) };
	}
	function checkpoint(name: string) {
		const saved = JSON.parse(read(name));
		assert.equal(saved.records, cursor);
		assert.equal(saved.planSha256, hashes["plan.json"]);
		const prefix = journal.slice(
			0,
			lines.slice(0, cursor).reduce((n, line) => n + line.length + 1, 0),
		);
		assert.equal(saved.journalSha256, sha(prefix));
		assert.deepEqual(
			saved.logs,
			Object.fromEntries(rows.slice(0, cursor).map((row) => [row.log.slice(5), row.sha256])),
		);
	}
	const isolation = take("env", "isolation");
	const npm = take("env", "npm");
	assert.equal(isolation.exit, 0);
	assert.equal(npm.exit, 0);
	const env: { node: string; network: string; uid: number } = JSON.parse(isolation.text);
	assert.equal(env.network, "ENETUNREACH");
	assert.equal(env.uid, 65534);
	function trial(id: string, snapshot: Snapshot): Trial {
		const checks: Check[] = [];
		for (const phase of phases) {
			const check = take(id, phase);
			if ((phase === "install" || phase === "tree") && check.exit !== 0)
				return { kind: "unavailable", reason: phase };
			checks.push(check);
		}
		return observe(checks, snapshot, manifest.package);
	}
	const A1 = trial("A1", A),
		B1 = trial("B1", B);
	checkpoint("day1.json");
	const A2 = trial("A2", A),
		B2 = trial("B2", B);
	checkpoint("ab.json");
	const verdict = decide([A1, A2], [B1, B2], A.version, manifest.target);
	const C: Snapshot = JSON.parse(read("reference.json"));
	assert.deepEqual(manifest.snapshots, { A: A.sha, B: B.sha, C: C.sha });
	assert.deepEqual(C.parents, [B.sha]);
	assert.deepEqual(changes(B.files, C.files), ["index.js", "index.test.js"]);
	assert.deepEqual(C.locked, B.locked);
	const C1 = trial("C1", C);
	assert.equal(rows.length, cursor);
	assert.equal(Object.keys(hashes).length, verified.size);
	return {
		node: env.node,
		npm: npm.text.trim(),
		snapshots: manifest.snapshots,
		commands: plan.commands,
		verdict,
		trials: { A1, B1, A2, B2, C1 },
		changedPackages: changes(A.locked, B.locked),
	};
}

function sha(data: Buffer | string) {
	return createHash("sha256").update(data).digest("hex");
}

function changes(left: Record<string, string>, right: Record<string, string>) {
	return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((k) => left[k] !== right[k]).sort();
}

function observe([, tree, load, call, test, probe]: Check[], snapshot: Snapshot, pkg: string): Trial {
	const { installed, entry, absent }: { installed: Record<string, string>; entry: string; absent: string[] } =
		JSON.parse(tree.text);
	const root = `node_modules/${pkg}`;
	if (installed[root] !== snapshot.version || !entry.startsWith(`file:///case/${root}/`))
		return { kind: "unavailable", reason: "version_mismatch" };
	if (absent.length || changes(installed, snapshot.locked).length)
		return { kind: "unavailable", reason: "tree_mismatch" };
	const info = {
		version: installed[root],
		entry,
		probe: probe.exit === 0 && probe.text.includes("default.sync matched"),
		testsPassed: Number(test.text.match(/^# pass (\d+)$/m)?.[1] ?? 0),
	};
	if (load.exit === 0 && load.text.trim() === "loaded WACZ") {
		return {
			kind: "checked",
			load: "pass",
			...info,
			call: call.exit === 0 && call.text.includes("constructor matched"),
			testExit: test.exit,
		};
	}
	// Drop stack frames, timestamps and the sandbox root. Preserve file, line, class and message.
	const location = load.text.match(/^file:\/\/\/case\/(.+:\d+)$/m)?.[1];
	const message = load.text.match(
		/^SyntaxError: The requested module '.+' does not provide an export named '.+'$/m,
	)?.[0];
	if (load.exit !== 1 || !location || !message?.startsWith(`SyntaxError: The requested module '${pkg}' `))
		return { kind: "unavailable", reason: "unrelated_or_missing_diagnostic" };
	return { kind: "failed", load: "failed", ...info, diagnostic: { location, message } };
}

if (import.meta.main) {
	assert(process.argv.length <= 3);
	const dir = process.argv[2] ?? archive;
	const result = replay(dir);
	if (result.earlier) console.log("Earlier attempt", result.earlier);
	console.table(result.trials, ["version", "load", "call", "testsPassed", "probe"]);
	if (result.repeated) console.log("Fresh repeat matched");
	console.log(result.node, result.npm, result.verdict);
}
