// Rebuild local call starts from pinned sources. Only parse the archived Jelly CLI stdout.
import assert from "node:assert/strict";
import { join } from "node:path";
import { scanClient } from "../../../src/analysis/call-index.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { allowedProjects, archive, authorize, readPlan } from "../ab-plan.ts";
import { base } from "../inputs.ts";
import { hash } from "../projects.ts";

type Job = {
	projectId: "js-wacz" | "setup-go";
	input: string;
	entry: string;
	member: string;
	pattern: string;
};
type Site = { file: string; line: number; column: number };
type Review = Site & { importLine: number; declaration: string; expression: string };
type Row = { id: string; phase: string; exit: number; text: string; elapsedMs: number; sha256: string };
type Receipts = {
	plan: string;
	lock: string;
	isolation: string;
	runner: string;
	src: Record<string, string>;
	rows: Row[];
};

const data = join(base, "week-3/jelly");

export function replayJelly() {
	const raw = safeRead(data, "receipts.json");
	assert.equal(hash(raw), "4439e7ea9937b3c9e6c8fec5ab6252249f53708666c5d5f91b6f53f78d613246", "jelly_receipts");
	const receipt: Receipts = JSON.parse(raw);
	const text = safeRead(data, "plan.json");
	assert.equal(hash(text), receipt.plan);
	assert.equal(hash(safeRead(data, "tool-lock.json")), receipt.lock);
	assert.equal(hash(safeRead(import.meta.dirname, "jelly_run.py")), receipt.runner);
	assert.equal(hash(safeRead(join(import.meta.dirname, ".."), "isolate.py")), receipt.isolation);
	const app = join(import.meta.dirname, "../../..");
	for (const [file, sha] of Object.entries(receipt.src)) {
		const root = file.startsWith("schema/") ? join(app, "../../packages") : app;
		assert.equal(hash(safeRead(root, file)), sha, file);
	}
	for (const row of receipt.rows) {
		assert.equal(hash(row.text), row.sha256, "jelly_log_digest");
		assert.equal(row.exit, 0);
	}
	const smoke = JSON.parse(receipt.rows[0].text);
	assert.equal(smoke.network, "ENETUNREACH");
	assert.equal(smoke.uid, 65534);
	const { jobs }: { jobs: Job[] } = JSON.parse(text);
	const review = safeRead(data, "review.json");
	assert.equal(hash(review), "b00dee6932b33f2439794b42e16753b1c523b26a85deb2f0190c60b15b372f8b");
	const sites: Record<Job["projectId"], Review[]> = JSON.parse(review);
	return jobs.map((job) => compare(job, receipt.rows, sites[job.projectId]));
}

function compare(job: Job, rows: Row[], review: Review[]) {
	const { projectId, entry, member, pattern, input } = job;
	const { grant, policy } = authorize(`ab-${projectId}`, allowedProjects);
	assert.equal(input, policy.input);
	assert.equal(grant.packageName, entry);
	assert.equal(pattern, `call <${entry}>.${member}`);
	const { plan, files } = readPlan(archive, grant, input);
	const [local, jelly] = rows.filter((row) => row.id === projectId);
	assert.equal(local.phase, "local");
	assert.equal(jelly.phase, "jelly");
	const scan = scanClient(entry, { files, snapshot: input, manifest: plan.sides.A.manifest, gaps: [] });
	const calls = scan.locations
		.filter(
			(p) =>
				p.kind === "call" &&
				p.entry === entry &&
				(p.exportName === "*" || p.exportName === "default") &&
				p.members.length === 1 &&
				p.members[0] === member,
		)
		.map(({ file, line, column }) => ({ file, line, column }));
	const reported = /^CALLS (.+)$/m.exec(local.text);
	assert(reported);
	assert.deepEqual(JSON.parse(reported[1]), { calls, scanned: scan.scanned }, "local_calls_changed");
	const modules = files.map((f) => f.file).filter((file) => !file.endsWith(".json"));
	assert.equal(scan.scanned, modules.length);
	const parsed = parseJelly(jelly.text, projectId, pattern, modules);
	const known = review.map(({ file, line, column, importLine, declaration, expression }) => {
		const lines = plan.sources[file].split(/\r?\n/);
		assert.equal(lines[importLine - 1], declaration);
		assert(lines[line - 1].startsWith(expression, column - 1));
		return { file, line, column };
	});
	return {
		projectId,
		pattern,
		scanned: scan.scanned,
		local: measure(local, calls, known),
		jelly: { ...measure(jelly, parsed.calls, known), warnings: parsed.warnings },
	};
}

/** Verify source and pattern identity and consume every reported match. */
export function parseJelly(text: string, projectId: string, pattern: string, modules: string[]) {
	const files = Array.from(text.matchAll(/^Analyzing module [^:\n]+:(.+) \(\d+\)$/gm), (m) => m[1]);
	assert.deepEqual(files.sort(), modules.toSorted(), "jelly_file_set");
	const stats = /^Analysis errors: 0, warnings: (\d+)\b/m.exec(text);
	assert(stats, "jelly_analysis_error");
	const calls = text
		.split("\n")
		.filter((s) => s.startsWith("Pattern #"))
		.map((s) => {
			const m =
				/^Pattern #([^:]+): (.+) matches \/case\/client\/(.+):(\d+):(\d+):\d+:\d+ \(confidence: (high|low)\)$/.exec(
					s,
				);
			assert(m && m[1] === projectId && m[2] === pattern && modules.includes(m[3]), "jelly_pattern_scope");
			return { file: m[3], line: Number(m[4]), column: Number(m[5]) };
		});
	const count = /^Matches: (\d+) \(patterns: 1\)$/m.exec(text);
	assert(count && Number(count[1]) === calls.length, "jelly_match_count");
	return { calls, warnings: Number(stats[1]) };
}

function measure(row: Row, calls: Site[], known: Site[]) {
	const metrics = /^METRICS (.+)$/m.exec(row.text);
	assert(metrics);
	const { node, peakKiB } = JSON.parse(metrics[1]);
	assert.equal(node, "v24.14.0");
	assert(Number.isSafeInteger(peakKiB) && peakKiB > 0 && row.elapsedMs > 0);
	const has = (sites: Site[], p: Site) =>
		sites.some((q) => p.file === q.file && p.line === q.line && p.column === q.column);
	return {
		elapsedMs: row.elapsedMs,
		peakKiB: Number(peakKiB),
		calls,
		knownHits: known.filter((p) => has(calls, p)),
		knownMisses: known.filter((p) => !has(calls, p)),
		unreviewed: calls.filter((p) => !has(known, p)),
	};
}

if (import.meta.main) console.log(JSON.stringify(replayJelly(), null, 2));
