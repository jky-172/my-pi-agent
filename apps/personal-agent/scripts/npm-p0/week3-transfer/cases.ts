// Project public registry releases onto the static-only fields used by the frozen six-project ranker.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { compareApi, type Mode } from "../../../src/analysis/package-api.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import type { Lock } from "../registry.ts";
import { digest } from "../week3/cases.ts";
import type { StaticCase } from "../week3/static.ts";
import { reserve, send } from "../week3-explain/transport.ts";
import type { Proposal } from "../week3-live/ranking.ts";
import { rankRequest } from "../week3-repair/ranking.ts";
import { commonJs } from "./commonjs.ts";
import { artifact, evidence, frozen, root } from "./source.ts";

type Pin = Lock & { version: string };
export const p: Proposal = {
	checked: null,
	refs: [],
	omitted: 0,
	sites: [],
	ruleSites: [],
	reason: "no_release_evidence",
};

export function cases() {
	const plan = frozen();
	const pins: Record<string, Pin> = JSON.parse(safeRead(evidence, "pins.json"));
	return plan.cases.map(([client, packageName, to], i) => {
		const version = pins[client].version,
			from = pins[packageName].version;
		const downstream = artifact(client, version, pins[client]);
		const before = artifact(packageName, from, pins[packageName]);
		const after = artifact(packageName, to);
		const manifest = downstream.files.get("package.json");
		assert(manifest);
		const range = JSON.parse(manifest).dependencies[packageName];
		assert(range && semver.satisfies(from, range) && semver.gt(to, from));
		const files = Array.from(downstream.files, ([file, source]) => ({ file, source })).filter((f) =>
			/\.[cm]?js$/.test(f.file),
		);
		assert(files.length);
		const scan = scanClient(packageName, { snapshot: downstream.ref.sha256, manifest, files, gaps: [] });
		assert.equal(scan.locations.length, 0);
		scan.locations.push(...commonJs(packageName, downstream.ref.sha256, files));
		assert(scan.locations.length > 0, "empty_candidates");
		scan.gaps.push("partial_commonjs_direct_bindings_only");
		const keys: { entry: string; mode: Mode }[] = [];
		for (const { entry, mode } of scan.locations)
			if (mode !== "unknown" && !keys.some((k) => k.entry === entry && k.mode === mode)) keys.push({ entry, mode });
		if (!keys.length) keys.push({ entry: packageName, mode: "require" });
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
		const caseId = `npm-${i + 1}`;
		const details = { api, ranked, gaps: scan.gaps, check: `${caseId}/packages` };
		// StaticCase is closed over six legacy IDs and execution jobs. The sealed rerank path reads
		// only info, details and B sites. Never supply this projection to a log or execution path.
		const item = {
			info: { caseId, packageName, from, to },
			details,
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
			files: files.map(({ file, source }) => ({ file, hash: hash(source) })),
			scanned: scan.scanned,
			pool: sites.length,
			gaps: scan.gaps,
		};
		return {
			source,
			item,
			slots: plan.arms.map((arm) => ({
				id: `${caseId}-${arm}`,
				arm,
				request: arm === "original" ? request : { ...request, system: `${request.system}\n${plan.detail}` },
			})),
		};
	});
}

export async function prepare() {
	const plan = frozen(),
		items = cases();
	const slots = items.flatMap((row) => row.slots);
	assert.equal(slots.length, plan.maxRequests);
	assert(slots.length * reserve("flash") <= plan.capMicroCny);
	const requests = [];
	for (const { id, request } of slots) {
		const mock = await send("flash", request, 10000, () => {}, {
			key: "unused",
			request: async () => new Response("", { status: 400 }),
		});
		assert(mock.httpStatus === 400 && mock.bodyHash);
		requests.push({ id, request: digest(request), body: mock.bodyHash, bytes: mock.bytes });
	}
	const code = [
		"source.ts",
		"cases.ts",
		"commonjs.ts",
		"../../../src/analysis/frozen-program.ts",
		"dispatch.ts",
		"../registry.ts",
		"../../evaluation/flash-budget.ts",
		"../../../src/agent/model.ts",
	];
	const manifest = {
		emptyPreflight: hash(safeRead(root, "plan.json")),
		freeze: hash(safeRead(root, "freeze.json")),
		pins: hash(safeRead(evidence, "pins.json")),
		code: Object.fromEntries(code.map((name) => [name, hash(readFileSync(join(import.meta.dirname, name)))])),
		sources: items.map((row) => row.source),
		requests,
	};
	return { items, slots, manifest };
}
