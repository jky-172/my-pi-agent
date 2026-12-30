// Rank eligible repositories before annotation. All new inputs belong exclusively to the sealed split.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import type { Sample } from "../evaluation/inputs.ts";
import { normalizedBodySha256, verifyHistory } from "./exclude.ts";
import {
	cache,
	content,
	type Entry,
	eligibleText,
	hash,
	ordering,
	pool,
	root,
	type Screened,
	type Source,
} from "./screen.ts";

export type Item = Entry & { id: string };

export function loadInputs() {
	const items: Item[] = JSON.parse(readFileSync(join(root, "inputs.json"), "utf8"));
	const audit = guard();
	assert.equal(items.length, 200);
	assert.equal(new Set(items.map((item) => item.repository.split("/")[0].toLowerCase())).size, 200);
	const samples = items.map(
		({ id, repository, packageName, installedVersion, targetVersion, release, provenance }, i): Sample => {
			assert.equal(id, `H${String(i + 1).padStart(3, "0")}`);
			assert.equal(release.repository, repository);
			assert.equal(release.releaseUrl, `https://github.com/${repository}/releases/tag/${release.tagName}`);
			assert(
				[targetVersion, `v${targetVersion}`].includes(release.tagName) &&
					semver.lt(installedVersion, targetVersion),
			);
			assert(provenance.previousTime < provenance.targetTime && provenance.targetTime < "2026-12-16T00:00:00Z");
			assert(eligibleText(release.rawBody) && release.publishedAt < "2026-12-16T00:00:00Z");
			assert.equal(provenance.bodyHash, hash(release.rawBody));
			assert(audit.admit(items[i]), "holdout overlap");
			return {
				id,
				cohort: "public",
				evidence: {
					packageName,
					installedVersion,
					targetVersion,
					repository,
					queries: [],
					releases: [{ ref: "r1", version: targetVersion, release, snapshotRef: hash(JSON.stringify(release)) }],
				},
			};
		},
	);
	return { items, samples };
}

// A template collision excludes the release even across unrelated package and repository names.
function guard() {
	const history = verifyHistory();
	const repos = new Set(history.repositories),
		packages = new Set(history.packages),
		ids = new Set(history.releaseIds);
	const raw = new Set(history.rawBodySha256),
		norm = new Set(history.normalizedBodySha256);
	const prose: Set<string>[] = [];
	function terms(text: string) {
		return new Set(content(text).flatMap((line) => line.split(" ")));
	}
	for (const file of Object.keys(history.sources)) {
		if (!file.endsWith("/public/inputs.json") && file !== "experiments/week-9-10/releases.json") continue;
		const rows: Entry[] = JSON.parse(readFileSync(join(root, "../..", file), "utf8"));
		for (const row of rows) prose.push(terms(row.release.rawBody));
	}
	function admit(e: Entry) {
		const repo = e.repository.toLowerCase(),
			pkg = e.packageName.toLowerCase();
		const { releaseId, rawBody } = e.release;
		const body = hash(rawBody),
			template = normalizedBodySha256(rawBody);
		if (repos.has(repo) || packages.has(pkg) || ids.has(releaseId) || raw.has(body) || norm.has(template))
			return false;
		const words = terms(rawBody);
		if (
			prose.some((other) => {
				let common = 0;
				for (const word of words) if (other.has(word)) common++;
				return common >= 0.85 * (words.size + other.size - common);
			})
		)
			return false;
		repos.add(repo);
		packages.add(pkg);
		ids.add(releaseId);
		raw.add(body);
		norm.add(template);
		prose.push(words);
		return true;
	}
	return { history, admit };
}

export function choose(pool: Source[], commit: "dry" | "lock") {
	const { history, admit } = guard();
	const groups = new Map<string, number>();
	const rows = pool
		.map((source) => {
			const repo = source.repository.toLowerCase();
			const file = join(cache, `${ordering(source)}.json`);
			const row: Screened =
				history.repositories.includes(repo) || history.packages.includes(source.packageName.toLowerCase())
					? { ...source, outcome: "historical", eligible: [] }
					: JSON.parse(readFileSync(file, "utf8"));
			assert.equal(source.packageName, row.packageName);
			assert.equal(source.repository, row.repository);
			return { ...row, rank: ordering(source), owner: repo.split("/")[0], depth: 0, selected: "" };
		})
		.sort((a, b) => a.rank.localeCompare(b.rank));
	for (const row of rows) {
		if (!row.eligible.length) continue;
		row.depth = (groups.get(row.owner) ?? 0) + 1;
		groups.set(row.owner, row.depth);
	}
	const items: Item[] = [];
	const owners = new Set<string>();
	for (const row of rows.sort((a, b) => a.depth - b.depth || a.rank.localeCompare(b.rank))) {
		if (items.length === 200) break;
		if (owners.has(row.owner)) continue;
		for (const item of row.eligible) {
			assert.equal(item.repository.toLowerCase(), row.repository.toLowerCase());
			assert.equal(item.packageName, row.packageName);
			if (item.provenance.targetTime >= "2026-12-16T00:00:00Z" || !admit(item)) continue;
			row.selected = `H${String(items.length + 1).padStart(3, "0")}`;
			items.push({ id: row.selected, ...item });
			owners.add(row.owner);
			break;
		}
	}
	const outcomes: Record<string, number> = {};
	for (const row of rows) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
	const summary = { selected: items.length, owners: owners.size, outcomes };
	console.log(summary);
	if (commit === "lock") {
		assert.equal(items.length, 200);
		const screening = rows.map(({ eligible, ...row }) => ({
			...row,
			candidates: eligible.map((e) => ({ releaseId: e.release.releaseId, hash: e.provenance.bodyHash })),
		}));
		const save = (file: string, value: unknown) =>
			writeFileSync(join(root, file), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
		save("screening.json", { at: new Date().toISOString(), summary, screening });
		save("inputs.json", items);
		loadInputs();
	}
}

if (import.meta.main) {
	const [mode, ...extra] = process.argv.slice(2);
	assert(!extra.length && (mode === "dry" || mode === "lock"));
	choose(pool, mode);
}
