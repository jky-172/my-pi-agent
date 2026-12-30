// Generate all static arms from pinned sources and tarballs before the worker can start.
import assert from "node:assert/strict";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { type ImportIndex, indexFile } from "../../../src/analysis/import-index.ts";
import { compareApi, type Mode } from "../../../src/analysis/package-api.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { digest, dir, grants, ids, notes, packages, type Task, taskFor } from "./cases.ts";
import { record, withheld } from "./protocol.ts";
import type { Site } from "./score.ts";

type Timing = { caseId: string; B: number; rules: number };
function registrations(task: Task): Site[] {
	const { plan } = task;
	const config = plan.sources[".eslintrc.json"];
	if (!config || !plan.package.startsWith("eslint-plugin-")) return [];
	const plugin = plan.package.slice("eslint-plugin-".length);
	return config.split(/\r?\n/).flatMap((line, i) => {
		const at = line.indexOf(`"${plugin}"`);
		return at >= 0 && line.includes('"plugins"')
			? [
					{
						kind: "config",
						file: ".eslintrc.json",
						line: i + 1,
						column: at + 2,
						entry: plan.package,
						exportName: plugin,
						members: [],
					},
				]
			: [];
	});
}

function build(task: Task, saved?: Timing) {
	const { info, plan, files } = task;
	const { caseId, from, to, packageName } = info;
	const registry = notes(task);
	const old: ImportIndex = { imports: [], filesScanned: 0, filesSkipped: 0, gaps: [], collectedAt: info.cutoff };
	for (const { file, source } of files) if (/\.[cm]?tsx?$/.test(file)) indexFile(file, source, info.sourceDigest, old);
	const named = old.imports.filter((i) => i.packageName === packageName);
	const start = performance.now();
	const { before, after } = packages(task);
	const scan = scanClient(packageName, {
		snapshot: info.sourceDigest,
		manifest: plan.sides.A.manifest,
		files: files.filter((f) => f.file !== ".eslintrc.json"),
		gaps: [],
	});
	const keys: { entry: string; mode: Mode }[] = [];
	for (const { entry, mode } of scan.locations)
		if (mode !== "unknown" && !keys.some((k) => k.entry === entry && k.mode === mode)) keys.push({ entry, mode });
	if (!keys.length) keys.push({ entry: packageName, mode: "require" });
	const api = keys.map(({ entry, mode }) => compareApi(packageName, entry, mode, before.files, after.files));
	const { ranked } = rank(scan, api);
	const config = registrations(task);
	const staticMs = performance.now() - start;
	// The rule sees only the same archived release text. A mentioned symbol cannot prove removal.
	const ruleStart = performance.now();
	const mentions = registry.flatMap((r) =>
		r.body.split(/\r?\n/).flatMap((line, i) => {
			const words = new Set(line.match(/[a-zA-Z_$][\w$]*/g));
			const ids = ranked.filter((p) => words.has(p.members[0] ?? p.exportName)).map((p) => p.id);
			return ids.length ? [{ release: r.id, line: i + 1, ids }] : [];
		}),
	);
	const boost = new Set(mentions.flatMap((m) => m.ids));
	const tier = (s: (typeof ranked)[number]) => (s.risk ? 0 : boost.has(s.id) ? 1 : 2);
	const reordered = [...ranked].sort((a, b) => tier(a) - tier(b));
	const timing = saved ?? { caseId, B: staticMs, rules: performance.now() - ruleStart };
	assert(timing.caseId === caseId && [timing.B, timing.rules].every((t) => Number.isFinite(t) && t >= 0), "timing");
	const evidence = {
		caseId,
		sha: info.sha,
		from,
		to,
		source: info.sourceDigest,
		packages: digest([before.ref, after.ref]),
		releases: digest(registry),
		named: digest(named),
		proposal: null,
		pool: digest(ranked),
	};
	const check = `${caseId}/packages`;
	function predict(group: "B" | "R", pool: typeof ranked) {
		const sites: Site[] = [
			...pool.map(({ kind, file, line, column, entry, exportName, members }) => ({
				kind,
				file,
				line,
				column,
				entry,
				exportName,
				members,
			})),
			...config,
		];
		const risk = pool.some((p) => p.risk);
		return record(group, evidence, {
			status: "completed",
			sites,
			decision: risk ? "risk" : "unknown",
			reason: risk
				? "bound_package_change"
				: config.length
					? "configuration_only"
					: sites.length
						? "usage_without_proven_removal"
						: "no_direct_binding",
			claims: risk ? [{ from, to, site: sites[0], scope: "static", check, decision: "risk" }] : [],
			ms: timing.B + (group === "R" ? timing.rules : 0),
		});
	}
	const rows = [
		withheld("A", evidence, named.length ? "no_shared_proposal" : "no_ts_named_import"),
		predict("B", ranked),
		withheld("C", evidence, "no_shared_proposal_or_paid_grant"),
		predict("R", reordered),
	];
	const details = {
		caseId,
		scanned: scan.scanned,
		gaps: scan.gaps,
		check,
		api,
		before: before.ref,
		after: after.ref,
		releases: registry.map(({ id, version, body }) => ({ id, version, hash: hash(body) })),
		named,
		ranked,
		mentions,
		ruleOrder: reordered.map((p) => p.id),
	};
	return { task, info: { ...info, tsNamed: !!named.length }, evidence, details, rows, timing };
}

export function lines(rows: unknown[]) {
	return rows.map((r) => `${JSON.stringify(r)}\n`).join("");
}
export function staticBatch(mode: "capture" | "verify") {
	const saved: Timing[] | null = mode === "verify" ? JSON.parse(safeRead(dir, "timings.json")) : null;
	if (saved) assert.equal(saved.length, ids.length);
	const cases = ids.map((id, i) => build(taskFor(id, grants), saved?.[i]));
	const files = {
		"inputs.jsonl": lines(cases.map((c) => c.info)),
		"static.jsonl": lines(cases.flatMap((c) => c.rows)),
		"static-evidence.jsonl": lines(cases.map((c) => c.details)),
	};
	if (mode === "capture") {
		publish(
			dir,
			"timings.json",
			cases.map((c) => c.timing),
		);
		for (const [name, data] of Object.entries(files)) storeOnce(dir, name, data);
	}
	const manifest = {
		...Object.fromEntries(
			Object.entries(files).map(([name, data]) => {
				assert.equal(hash(safeRead(dir, name)), hash(data), `static_mismatch:${name}`);
				return [name, hash(data)];
			}),
		),
		timing: hash(safeRead(dir, "timings.json")),
	};
	if (mode === "capture") publish(dir, "static-seal.json", manifest);
	assert.deepEqual(JSON.parse(safeRead(dir, "static-seal.json")), manifest, "static_seal");
	return cases;
}
export type StaticCase = ReturnType<typeof build>;
if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["capture"]);
	console.table(
		staticBatch("capture").map((c) => ({
			caseId: c.info.caseId,
			scanned: c.details.scanned,
			pool: c.details.ranked.length,
			mentions: c.details.mentions.length,
		})),
	);
}
