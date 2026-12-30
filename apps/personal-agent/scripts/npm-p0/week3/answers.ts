// Scoring side only. Rebuild bounded development labels from the prewritten inventory and raw checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { safeRead } from "../../../src/tools/project.ts";
import type { Receipt } from "../ab-session.ts";
import { base } from "../inputs.ts";
import { hash } from "../projects.ts";
import { digest, dir, ids, type Task } from "./cases.ts";
import { projectLog, receipts } from "./diagnostics.ts";
import type { Label, Site } from "./score.ts";

type Inventory = Pick<Label, "caseId" | "sites" | "complete"> & { notes: string };
type Point = { line: number; column: number };
type TestReport = {
	results: { name: string; tests: [string, string][] }[];
	coverage: { file: string; spans: Record<string, { start: Point; end: Point }>; counts: Record<string, number> };
};

export function answers(tasks: Task[]) {
	const inventory = safeRead(dir, "scoring/locations.jsonl");
	assert.equal(
		hash(inventory),
		"4e1642df8dc524c0c9efbc1cac4f23491ad78b2366fe31a4fcdfdd0f4a3b3127",
		"inventory_changed",
	);
	const known: Inventory[] = inventory
		.trimEnd()
		.split("\n")
		.map((s) => JSON.parse(s));
	assert.deepEqual(
		known.map((v) => v.caseId),
		ids,
	);
	assert.deepEqual(
		tasks.map((v) => v.info.caseId),
		ids,
	);
	return tasks.map((task, i) => {
		const { info, plan } = task;
		const { caseId, from, to, packageName } = info;
		const { sites, complete, notes } = known[i];
		for (const s of sites) {
			const line = plan.sources[s.file].split(/\r?\n/)[s.line - 1];
			assert(line?.[s.column - 1]?.trim() && s.entry === packageName, "label_source");
		}
		const all = receipts(task);
		const logs = all.map((r) => projectLog(task, r));
		const rounds = all.map(({ label, rows, issue }) => ({
			label,
			issue,
			checks: rows.map(({ phase, exit, sha256 }) => ({ phase, exit, sha256 })),
		}));
		const facts = {
			caseId,
			change: { packageName, from, to },
			sites,
			complete,
			notes,
			rounds,
			independent: false,
			review: "pending" as const,
		};
		const evidence: Label["evidence"] = [];
		let outcome: Label["outcome"] = "insufficient";
		let basis: string;
		let tests: ReturnType<typeof jest>[] = [];
		let cache: ReturnType<typeof checkoutCache> | null = null;
		switch (caseId) {
			case "js-wacz": {
				const signature = "SyntaxError: The requested module 'glob' does not provide an export named 'default'";
				for (const r of all) {
					const old = r.label.startsWith("A");
					for (const phase of ["load", "call", "test", "probe"]) {
						const row = r.rows.find((v) => v.phase === phase);
						assert(row && row.exit === (old ? 0 : 1));
						if (!old) assert(row.text.includes(signature));
						if (phase === "load" && !old)
							assert.match(
								row.text,
								/^file:\/\/\/case\/index\.js:9\r?\nimport glob from 'glob'\r?\n {7}\^\^\^\^/,
							);
						if (phase === "probe" && old) assert.match(row.text, /default.sync matched/);
					}
				}
				const diagnostic: Site = {
					file: "index.js",
					line: 9,
					column: 8,
					kind: "diagnostic",
					entry: "",
					exportName: "",
					members: [],
				};
				sites.push(diagnostic);
				complete.push("diagnostic");
				evidence.push(
					{ check: "js-wacz/packages", decisions: ["risk"], sites: sites.filter((s) => s.kind === "import") },
					{ check: `js-wacz/load/${digest(logs)}`, decisions: ["regression"], sites: [diagnostic] },
				);
				outcome = "regression";
				basis =
					"Known load failure at the default import. Same signature in isolated entry probe. The sync call is not reached.";
				break;
			}
			case "setup-go":
			case "setup-python": {
				tests = all.map((r) => jest(task, r));
				outcome = "passed";
				basis =
					"Selected Jest assertions only. Statement coverage does not establish that every expression executed.";
				break;
			}
			case "checkout": {
				for (const [j, r] of all.entries()) {
					if (r.label.startsWith("A")) {
						assert.equal(r.rows.find((v) => v.phase === "lint")?.exit, 1, "original_lint");
						assert.equal(logs[j].exit, 0, "original_compile");
					} else assert.equal(logs[j].error, "ENOTCACHED", "target_install");
				}
				cache = checkoutCache();
				basis =
					"Original lint failure and unresolved installation on target. Metadata restored in a separate diagnostic only.";
				break;
			}
			case "setup-node":
				assert(
					logs.every((l) => l.exit === 0 && !l.error),
					"alias_compile",
				);
				outcome = "passed";
				basis = "Only project compilation with the v4 alias. No runtime claim for the Windows fallback.";
				break;
			case "stale":
				assert(
					logs.every((l) => l.exit === 0 && !l.error),
					"stale_compile",
				);
				basis = "No direct use identified. Project compilation cannot establish a related behavior check.";
				break;
		}
		return { ...facts, outcome, basis, evidence, tests, cache } satisfies Label &
			typeof facts & { basis: string; tests: typeof tests; cache: typeof cache };
	});
}

function jest(task: Task, receipt: Receipt) {
	const python = task.info.caseId === "setup-python";
	const check = receipt.rows.find((r) => r.phase === "test");
	const result = check?.text.split("\n").find((l) => l.startsWith("RESULT "));
	assert(check && check.exit === 0 && result, "missing_jest");
	const { results, coverage }: TestReport = JSON.parse(result.slice(7));
	const cmd = task.plan.commands.test;
	assert.equal(results.length, 1);
	assert.equal(results[0].name, `/case/${cmd[5]}`);
	const passed = results[0].tests.filter(([, s]) => s === "passed").map(([n]) => n);
	assert(results[0].tests.every(([, s]) => s === "passed" || s === "pending"));
	assert(
		python
			? cmd[7] === "^validateVersion " &&
					passed.length === 10 &&
					passed.every((n) => n.startsWith("validateVersion "))
			: passed.length === 1 && passed[0].endsWith(cmd[7]),
	);
	const file = python ? "src/utils.ts" : "src/installer.ts";
	assert.equal(coverage.file, `/case/${file}`);
	const points = python
		? [[68, 47, 10]]
		: [
				[399, 22, 2],
				[410, 23, 2],
				[478, 32, 0],
			];
	const statements = points.map(([line, column, hits]) => {
		const counts = Object.entries(coverage.spans)
			.filter(
				([, s]) =>
					s.start.line === line && s.start.column < column && (s.end.line > line || s.end.column >= column),
			)
			.map(([id]) => coverage.counts[id]);
		assert(counts.length && Math.max(...counts) === hits, `coverage:${file}:${line}`);
		return { line, column, counts };
	});
	return { label: receipt.label, file, passed, statements };
}

function checkoutCache() {
	const folder = join(base, "closeout/cache");
	const raw = safeRead(folder, "seed.json");
	assert.equal(hash(raw), "74b834365a4e2f0dacd21b284755b92138210ca6b504c1dce976065286ac25e0");
	const seed = JSON.parse(raw);
	assert.equal(hash(gunzipSync(readFileSync(join(folder, "packument.json.gz")))), seed.sha256);
	const trials = ["attempts/probe.json", "probe.json"].map((file) => {
		const rows: Receipt["rows"] = JSON.parse(safeRead(folder, file));
		for (const row of rows) assert.equal(hash(row.text), row.sha256);
		const install = rows.at(-1);
		assert(install && install.phase === "install" && install.exit === 1);
		return { file, digest: install.sha256, code: install.text.match(/^npm error code (\w+)$/m)?.[1] };
	});
	assert.deepEqual(
		trials.map((r) => r.code),
		["ENOTCACHED", "ERESOLVE"],
	);
	return { package: seed.package, metadata: seed.sha256, trials };
}
