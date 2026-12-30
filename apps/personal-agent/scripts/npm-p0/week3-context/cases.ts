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
	const history = JSON.parse(safeRead(flash, "flash-200/history.json"));
	for (const data of [exclude, history, claims, fields]) {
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
	const rejected: { client: string; reason: string }[] = [];
	function build([client, version, packageName, from, to]: (typeof plan.cases)[number], i: number) {
		const downstream = artifact(client, version),
			before = artifact(packageName, from),
			after = artifact(packageName, to);
		for (const { ref } of [downstream, before, after]) {
			assert(
				!prior.names.has(ref.name) &&
					!prior.repos.has(ref.repo) &&
					!packages.has(ref.name) &&
					!repositories.has(ref.repo),
				"prior_identity",
			);
		}
		const manifest = downstream.files.get("package.json");
		assert(manifest);
		const range = JSON.parse(manifest).dependencies[packageName];
		assert(
			semver.satisfies(from, range) && !semver.satisfies(to, range) && semver.major(to) > semver.major(from),
			"range",
		);
		const files = Array.from(downstream.files, ([file, source]) => ({ file, source })).filter(
			(f) => /\.[cm]?js$/.test(f.file) && !f.file.startsWith("dist/cjs/"),
		);
		const snapshot = downstream.ref.sha256;
		const scan = scanClient(packageName, { snapshot, manifest, files, gaps: ["published_js_subset"] });
		if (scan.gaps.includes("require")) {
			scan.locations.push(...commonJs(packageName, snapshot, files));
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
		const caseId = `context-${i + 1}`;
		// The original StaticCase union includes six historical execution plans. Only these fields reach rerank.
		const item = {
			info: { caseId, packageName, from, to },
			details: { api, ranked, gaps: scan.gaps, check: `${caseId}/packages` },
			rows: [{ sites: [] }, { sites }],
		} as unknown as StaticCase;
		const request = rankRequest(item, p, "rerank", []);
		const source = {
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
	const items = [];
	for (const candidate of plan.cases) {
		if (items.length === plan.maxRequests) break;
		try {
			const row = build(candidate, items.length);
			const { downstream, before, after } = row.source;
			for (const ref of [downstream, before, after]) {
				packages.add(ref.name);
				repositories.add(ref.repo);
			}
			items.push(row);
		} catch (e) {
			if (
				!(e instanceof assert.AssertionError) ||
				!["tar_type", "no_bindings", "prior_identity", "range", "registry_failed", "unknown_repository"].includes(
					e.message,
				)
			)
				throw e;
			rejected.push({ client: candidate[0], reason: e.message });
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
