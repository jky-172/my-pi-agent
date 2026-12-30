// Keep a permanent development exclusion list. Read only identity metadata from earlier screening records.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { dir } from "../week3/cases.ts";
import { encode } from "./dispatch.ts";
import { evidence, root } from "./source.ts";

type Prior = { repo: string; upstream: string; packageName: string };
type Pair = { client: string; version: string; packageName: string; from: string; to: string };
export function exclusions() {
	const raw = safeRead(root, "wire.json");
	const { sources }: { sources: Pair[] } = JSON.parse(raw);
	const screen = safeRead(dir, "screen/handoff-v2.json");
	const old = safeRead(dir, "inputs.jsonl");
	const prior: Prior[] = old
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	const handoff: { candidates: { repo: string; upstream: string; package: string }[] } = JSON.parse(screen);
	const used = prior.concat(handoff.candidates.map((c) => ({ ...c, packageName: c.package })));
	const repos = new Set(used.flatMap((r) => [r.repo.toLowerCase(), r.upstream.toLowerCase()]));
	const base = join(dir, "../..");
	const history = safeRead(base, "flash-200/history.json");
	const a = safeRead(base, "flash-200/screening.json");
	const b = safeRead(base, "flash-c8-200/screening.json");
	const seen: { repositories: string[]; packages: string[] } = JSON.parse(history);
	const screened: { packageName: string }[] = [...JSON.parse(a).screening, ...JSON.parse(b).rows];
	const names = new Set([...used, ...screened].map((c) => c.packageName).concat(seen.packages));
	const historic = new Set(seen.repositories.map((n) => n.toLowerCase()));
	const repositories = new Set<string>();
	const packages = new Set<string>();
	function repository(name: string, version: string) {
		const { metadata } = JSON.parse(safeRead(evidence, `${name}-${version}.json`));
		const url: string = JSON.parse(metadata).repository.url;
		const repo = url
			.split("github.com/")[1]
			.replace(/\.git$/, "")
			.toLowerCase();
		assert(!names.has(name) && !repos.has(repo), "previous_sample");
		packages.add(name);
		repositories.add(repo);
		return repo;
	}
	const pairs = sources.map(({ client, version, packageName, from, to }) => ({
		client,
		version,
		packageName,
		from,
		to,
		downstream: repository(client, version),
		before: repository(packageName, from),
		after: repository(packageName, to),
	}));
	assert.equal(packages.size, 12);
	const overlaps = [...repositories].filter((repo) => historic.has(repo));
	return encode({
		scope: "development-only",
		inputs: [raw, old, screen, history, a, b].map((value) => hash(value)),
		packages: [...packages].sort(),
		repositories: [...repositories].sort(),
		historicalRepositories: overlaps,
		pairs,
	});
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["publish"]);
	const result = exclusions();
	storeOnce(root, "exclude.json", result);
	console.log(hash(result));
}
