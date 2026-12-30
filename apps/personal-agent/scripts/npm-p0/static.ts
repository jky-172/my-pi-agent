// B is frozen before any ranking experiment. Historical choices are evaluated separately on the TS subset.
import assert from "node:assert/strict";
import ts from "typescript";
import { matchSymbol, rank, scanClient } from "../../src/analysis/call-index.ts";
import { compareApi, type Mode } from "../../src/analysis/package-api.ts";
import { load, save } from "../../src/analysis/store.ts";
import { safeRead } from "../../src/tools/project.ts";
import { type Frozen, parents, prior, publish, thaw } from "./inputs.ts";
import { type Grant, hash } from "./projects.ts";

export const versions = {
	packages: "node18-1",
	locations: "lexical-1",
	ranking: "entry-production-file-site-1",
	typescript: ts.version,
};
export async function analyze(dir: string, allowed: Grant[]) {
	const inputs: Frozen[] = JSON.parse(safeRead(dir, "inputs.json"));
	assert.deepEqual(
		inputs.map((i) => i.origin.id),
		parents,
	);
	const results = [];
	for (const item of inputs) {
		const parent = await prior(item.origin.id, allowed);
		const start = performance.now();
		const { project, origin, release, ctx } = parent;
		const { files, packages, snapshot, excluded, limits } = thaw(dir, parent, item);
		const { projectId, packageName } = origin.grant;
		const client = { files, snapshot, manifest: project.manifest, gaps: project.gaps };
		const scan = scanClient(packageName, client);
		const entries: { entry: string; mode: Mode }[] = [];
		for (const { entry, mode } of scan.locations) {
			if (mode === "unknown") continue;
			for (const path of [packageName, entry]) {
				if (!entries.some((e) => e.entry === path && e.mode === mode)) entries.push({ entry: path, mode });
			}
		}
		if (packages && !entries.length)
			entries.push({ entry: packageName, mode: "import" }, { entry: packageName, mode: "require" });
		const api = packages
			? {
					before: packages.before.ref,
					after: packages.after.ref,
					entries: entries.map(({ entry, mode }) =>
						compareApi(packageName, entry, mode, packages.before.files, packages.after.files),
					),
				}
			: null;
		const { ranked, top } = rank(scan, api?.entries ?? []);
		const staticMs = performance.now() - start;
		const subset = scanClient(packageName, { ...client, files: files.filter((f) => !/\.[cm]?jsx?$/i.test(f.file)) });
		const queries = parent.queries.map(({ query, coverage, matches }) => {
			const hits = subset.locations.filter(
				(l) => matchSymbol(l, query.exportName) && (!query.importPath || l.entry === query.importPath),
			);
			return {
				query,
				old: matches,
				coverage,
				calls: hits.filter((l) => l.kind === "call").map((l) => l.id),
				references: hits.filter((l) => l.kind !== "call").map((l) => l.id),
			};
		});
		const baseline = {
			old: parent.old,
			tsFiles: subset.scanned,
			tsGaps: subset.gaps,
			tsIds: subset.locations.map((l) => l.id),
			queries,
			addedJs: ranked.filter((l) => /\.[cm]?jsx?$/i.test(l.file)).map((l) => l.id),
		};
		const locations = {
			projectId,
			snapshot,
			excluded,
			limits,
			scanned: scan.scanned,
			moduleName: scan.moduleName,
			gaps: scan.gaps,
			ranked,
			top,
			baseline,
		};
		// A refreshed source set is a distinct capability. Keep the parent's scope for its own release reads.
		results.push({ projectId, ctx, release, api, locations, staticMs });
	}
	return { inputs, results };
}

export type Analysis = Awaited<ReturnType<typeof analyze>>["results"][number];
export const staticNames = ["inputs.json", "package-diff.json", "locations.json", "manifest.json"];
export function checksums(dir: string, names: string[]) {
	return Object.fromEntries(names.map((n) => [n, hash(safeRead(dir, n))]));
}
function tables(results: Analysis[]) {
	return {
		packages: { version: versions.packages, projects: results.map(({ projectId, api }) => ({ projectId, api })) },
		locations: { version: versions.locations, ranking: versions.ranking, projects: results.map((r) => r.locations) },
	};
}
export async function seal(dir: string, out: string, id: string, allowed: Grant[]) {
	const { inputs, results } = await analyze(dir, allowed);
	for (const item of inputs)
		for (const ref of [item.locked, item.target, item.source]) if (ref) assert.equal(save(out, load(dir, ref)), ref);
	const { packages, locations } = tables(results);
	publish(out, "inputs.json", inputs);
	publish(out, "package-diff.json", packages);
	publish(out, "locations.json", locations);
	publish(out, "manifest.json", {
		id,
		versions,
		node: process.version,
		sealedAt: new Date().toISOString(),
		projects: results.map(({ projectId, release, staticMs }) => ({
			projectId,
			release,
			staticMs,
			execution: "not_run",
		})),
	});
	publish(out, "seal.json", checksums(out, staticNames));
}
export async function verifyStatic(dir: string, id: string, allowed: Grant[]) {
	assert.deepEqual(JSON.parse(safeRead(dir, "seal.json")), checksums(dir, staticNames), "static_digest");
	const { inputs, results } = await analyze(dir, allowed);
	const { packages, locations } = tables(results);
	assert.deepEqual(JSON.parse(safeRead(dir, "package-diff.json")), packages, "package_mismatch");
	assert.deepEqual(JSON.parse(safeRead(dir, "locations.json")), locations, "location_mismatch");
	const manifest = JSON.parse(safeRead(dir, "manifest.json"));
	assert.equal(manifest.id, id);
	assert.deepEqual(manifest.versions, versions);
	assert(Number.isFinite(Date.parse(manifest.sealedAt)));
	assert.equal(manifest.projects.length, results.length);
	for (const [i, { projectId, release }] of results.entries()) {
		const { staticMs } = manifest.projects[i];
		assert(Number.isFinite(staticMs) && staticMs >= 0);
		assert.deepEqual(manifest.projects[i], { projectId, release, staticMs, execution: "not_run" });
	}
	return { inputs, results };
}
