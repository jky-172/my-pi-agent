// Adapt fresh published downstream releases to the sealed static ranker without creating execution evidence.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { compareApi, type Mode } from "../../../src/analysis/package-api.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { digest, dir } from "../week3/cases.ts";
import type { StaticCase } from "../week3/static.ts";
import { reserve, send } from "../week3-explain/transport.ts";
import { rankRequest } from "../week3-repair/ranking.ts";
import { p } from "../week3-transfer/cases.ts";
import { commonJs } from "../week3-transfer/commonjs.ts";
import { artifact, frozen, root } from "./source.ts";

function previous() {
	const flash = join(dir, "../..");
	const names = new Set<string>(),
		repos = new Set<string>();
	const exclude = JSON.parse(safeRead(dir, "transfer/exclude.json"));
	const claims = JSON.parse(safeRead(dir, "claims/wire.json")).exclude;
	const fields = JSON.parse(safeRead(dir, "fields/wire.json")).exclude;
	names.add("keyv");
	const context = JSON.parse(safeRead(dir, "context/wire.json")).exclude;
	for (const [client, , dep] of JSON.parse(safeRead(dir, "context/freeze.json")).cases) {
		names.add(client);
		names.add(dep);
	}
	const previousBatch = JSON.parse(safeRead(dir, "entries/wire.json"));
	for (const r of previousBatch.screened) {
		names.add(r.client);
		names.add(r.packageName);
		repos.add(r.downstream.repo);
		repos.add(r.before.repo);
	}
	for (const [client, , dep] of JSON.parse(safeRead(dir, "entries/freeze.json")).cases) {
		names.add(client);
		names.add(dep);
	}
	const history = JSON.parse(safeRead(flash, "flash-200/history.json"));
	for (const data of [exclude, history, claims, fields, context, previousBatch.exclude]) {
		for (const name of data.packages) names.add(name);
		for (const repo of data.repositories) repos.add(repo.toLowerCase());
	}
	for (const line of safeRead(dir, "inputs.jsonl").trim().split("\n")) {
		const r = JSON.parse(line);
		repos.add(r.repo.toLowerCase());
		repos.add(r.upstream.toLowerCase());
		names.add(r.packageName);
	}
	for (const r of JSON.parse(safeRead(dir, "screen/handoff-v2.json")).candidates) {
		repos.add(r.repo.toLowerCase());
		repos.add(r.upstream.toLowerCase());
		names.add(r.package);
	}
	const screening = new Set<string>();
	for (const r of [
		...JSON.parse(safeRead(flash, "flash-200/screening.json")).screening,
		...JSON.parse(safeRead(flash, "flash-c8-200/screening.json")).rows,
	]) {
		screening.add(r.packageName);
		if (r.selected) names.add(r.packageName);
	}
	return { names, repos, screening };
}

export async function prepare() {
	const plan = frozen(),
		prior = previous();
	const packages = new Set<string>(),
		repositories = new Set<string>();
	const rejected: { client: string; reason: string; caseId: string }[] = [];
	function build([client, version, packageName, from, to]: (typeof plan.cases)[number], i: number) {
		const downstream = artifact(client, version),
			before = artifact(packageName, from),
			after = artifact(packageName, to);
		for (const { ref } of [downstream, before, after]) {
			assert(!prior.names.has(ref.name) && !prior.repos.has(ref.repo), "prior_identity");
		}
		const manifest = downstream.files.get("package.json");
		assert(manifest);
		const range = JSON.parse(manifest).dependencies?.[packageName];
		assert(
			range &&
				semver.satisfies(from, range) &&
				!semver.satisfies(to, range) &&
				semver.major(to) > semver.major(from),
			"range",
		);
		const files = Array.from(downstream.files, ([file, source]) => ({ file, source })).filter(
			(f) => /\.[cm]?js$/.test(f.file) && !f.file.startsWith("dist/cjs/"),
		);
		const snapshot = downstream.ref.sha256;
		const scan = scanClient(packageName, { snapshot, manifest, files, gaps: ["published_js_subset"] });
		if (scan.gaps.includes("require")) {
			// Discover potential literals only. The frozen TypeScript extractor verifies the binding and its scope.
			const entries = new Set([packageName]);
			for (const { source } of files) {
				for (const hit of source.matchAll(/\brequire\s*\(\s*["']([\w@./-]+)["']\s*\)/g)) {
					if (hit[1].startsWith(`${packageName}/`)) entries.add(hit[1]);
				}
			}
			for (const name of entries) scan.locations.push(...commonJs(name, snapshot, files));
			scan.gaps.push("partial_commonjs_direct_bindings_only");
		}
		assert(scan.locations.length, "no_bindings");
		const keys: { entry: string; mode: Mode }[] = [];
		for (const { entry, mode } of scan.locations)
			if (mode !== "unknown" && !keys.some((k) => k.entry === entry && k.mode === mode)) keys.push({ entry, mode });
		const api = keys.map((k) => compareApi(packageName, k.entry, k.mode, before.files, after.files));
		const { ranked } = rank(scan, api);
		const sites = ranked.map(({ kind, file, line, column, entry, exportName, members }) => ({
			kind,
			file,
			line,
			column,
			entry,
			exportName,
			members,
		}));
		const caseId = `bindings-${i + 1}`;
		// The original StaticCase union includes six historical execution plans. Only these fields reach rerank.
		const item = {
			info: { caseId, packageName, from, to },
			details: { api, ranked, gaps: scan.gaps, check: `${caseId}/packages` },
			rows: [{ sites: [] }, { sites }],
		} as unknown as StaticCase;
		const request = rankRequest(item, p, "rerank", []);
		assert(Buffer.byteLength(JSON.stringify(request)) < 28500, "oversize");
		const production = ranked.filter((r) => r.group === "production" && r.mode !== "unknown");
		const marked = production.filter((s) => s.risk);
		const unmarked = production.filter((s) => !s.risk);
		const mixed = marked.some((s) => unmarked.some((t) => s.entry !== t.entry || s.exportName !== t.exportName));
		const source = {
			mixed,
			matched: [...new Set(marked.map((s) => s.risk).filter((s) => s !== null))],
			production: production.length,
			unmarked: unmarked.length,
			entries: [...new Set(api.map((a) => a.entry))],
			kinds: [...new Set(ranked.map((r) => r.kind))],
			changes: api.map((a) => ({ entry: a.entry, mode: a.mode, changes: a.changes })),
			caseId,
			client,
			version,
			packageName,
			range,
			from,
			to,
			downstream: downstream.ref,
			before: before.ref,
			after: after.ref,
			files: files.map((f) => f.file),
			pool: sites.length,
			risks: ranked.filter((s) => s.risk).length,
			gaps: scan.gaps,
		};
		return {
			source,
			item,
			slots: [{ id: caseId, request }],
		};
	}
	const screened = [];
	for (const candidate of plan.cases) {
		try {
			screened.push(build(candidate, plan.cases.indexOf(candidate)));
		} catch (e) {
			if (
				!(e instanceof assert.AssertionError) ||
				![
					"registry_limit",
					"invalid_registry_identity",
					"oversize",
					"tar_type",
					"no_bindings",
					"prior_identity",
					"range",
					"registry_failed",
					"unknown_repository",
				].includes(e.message)
			)
				throw e;
			rejected.push({
				client: candidate[0],
				reason: e.message,
				caseId: `bindings-${plan.cases.indexOf(candidate) + 1}`,
			});
		}
	}
	const priority = ({ source: s }: ReturnType<typeof build>) => [
		Number(s.mixed),
		Number(s.matched.length > 0),
		Number(s.changes.some((a) => a.changes.length > 0)),
		Number(s.entries.length > 1),
		Number(s.kinds.length > 1),
		Number(s.risks > 0 && s.risks < s.pool),
		s.entries.length,
		s.kinds.length,
	];
	screened.sort((a, b) => {
		const l = priority(a),
			r = priority(b);
		for (const [i, n] of l.entries()) if (n !== r[i]) return r[i] - n;
		return 0;
	});
	const items: ReturnType<typeof build>[] = [];
	const types = new Set<string>();
	const usedClients = new Set<string>();

	// Cover each available removal kind before filling by mixed production bindings and downstream diversity.
	for (const stage of ["new_type", "mixed", "risk", "control"]) {
		for (const row of screened) {
			if (stage === "new_type" && !row.source.matched.some((t) => t && !types.has(t))) continue;
			if (stage === "mixed" && !row.source.mixed) continue;
			if (stage === "risk" && !row.source.risks) continue;
			const { downstream, before, after } = row.source;
			if (
				items.length >= plan.maxRequests ||
				usedClients.has(downstream.name) ||
				items.filter((r) => r.source.before.repo === before.repo).length >= 4
			)
				continue;
			for (const ref of [downstream, before, after]) {
				packages.add(ref.name);
				repositories.add(ref.repo);
			}
			items.push(row);
			usedClients.add(downstream.name);

			for (const t of row.source.matched) if (t) types.add(t);
		}
	}
	const slots = items.flatMap((row) => row.slots);
	assert(slots.length > 0 && slots.length <= plan.maxRequests && slots.length * reserve("flash") <= plan.capMicroCny);
	const requests = [];
	for (const { id, request } of slots) {
		const mock = await send("flash", request, 10000, () => {}, {
			key: "unused",
			request: async () => new Response("", { status: 400 }),
		});
		assert(mock.httpStatus === 400 && mock.bodyHash, id);
		requests.push({ id, request: digest(request), body: mock.bodyHash, bytes: mock.bytes });
	}
	const files = [
		"source.ts",
		"cases.ts",
		"dispatch.ts",
		"../registry.ts",
		"../../evaluation/flash-budget.ts",
		"../../../src/agent/model.ts",
		"../../../src/analysis/frozen-program.ts",
	];
	const manifest = {
		screened: screened.map(({ source }) => source),
		rejected,
		freeze: hash(safeRead(root, "freeze.json")),
		code: Object.fromEntries(files.map((name) => [name, hash(readFileSync(join(import.meta.dirname, name)))])),
		exclude: {
			packages: [...packages],
			repositories: [...repositories],
			screenedNames: [...packages].filter((n) => prior.screening.has(n)),
		},
		sources: items.map((row) => row.source),
		requests,
	};
	return { items, slots, manifest };
}
if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["screen"]);
	const { manifest } = await prepare();
	console.log(manifest.rejected);
	for (const s of manifest.screened)
		console.log(
			s.client,
			s.version,
			s.packageName,
			s.from,
			s.to,
			s.pool,
			s.risks,
			s.unmarked,
			s.mixed,
			s.matched,
			s.changes.map((a) => a.changes.length),
		);
}
