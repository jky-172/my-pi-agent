// Select before either review. Rebuild the exact rank traversal and overlap audit during offline replay.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import type { Sample } from "../evaluation/inputs.ts";
import { normalizedBodySha256 } from "../holdout/exclude.ts";
import { content, type Entry, eligibleText, hash, type Screened } from "../holdout/screen.ts";
import type { Item } from "../holdout/select.ts";
import { candidates, prior, rank } from "./frame.ts";
import { app, cache, checkHost, parent, root } from "./host-lock.ts";

const cutoff = "2026-12-16T00:00:00Z";
const screen = join(root, "screening.json");
const inputs = join(root, "inputs.json");

function terms(body: string) {
	return new Set(content(body).flatMap((l) => l.split(" ")));
}

export function guard() {
	const { h, repositories, packages, owners, ids, bodies } = prior();
	const templates = new Set(h.normalizedBodySha256);
	const known: Set<string>[] = [];
	const inherited: Entry[] = JSON.parse(readFileSync(join(parent, "inputs.json"), "utf8"));
	for (const e of inherited) {
		assert(
			owners.has(e.repository.split("/")[0].toLowerCase()) &&
				repositories.has(e.repository.toLowerCase()) &&
				packages.has(e.packageName.toLowerCase()) &&
				ids.has(e.release.releaseId) &&
				bodies.has(hash(e.release.rawBody)),
		);
		templates.add(normalizedBodySha256(e.release.rawBody));
		known.push(terms(e.release.rawBody));
	}
	for (const file of Object.keys(h.sources)) {
		if (!file.endsWith("/inputs.json") && file !== "experiments/week-9-10/releases.json") continue;
		const rows: Entry[] = JSON.parse(readFileSync(join(app, file), "utf8"));
		for (const item of rows) if (item.release.rawBody) known.push(terms(item.release.rawBody));
	}
	const history = {
		repositories: repositories.size,
		packages: packages.size,
		owners: owners.size,
		releaseIds: ids.size,
		bodies: bodies.size,
		templates: templates.size,
		similarityReferences: known.length,
	};
	const selected: Set<string>[] = [];
	let maxHistorical = 0,
		maxWithin = 0;
	function admit(e: Entry) {
		const repo = e.repository.toLowerCase(),
			pkg = e.packageName.toLowerCase(),
			owner = repo.split("/")[0];
		const { releaseId, rawBody } = e.release;
		const sha = hash(rawBody),
			template = normalizedBodySha256(rawBody);
		if (
			owners.has(owner) ||
			repositories.has(repo) ||
			packages.has(pkg) ||
			ids.has(releaseId) ||
			bodies.has(sha) ||
			templates.has(template)
		)
			return false;
		const words = terms(rawBody);
		function similarity(others: Set<string>[]) {
			let max = 0;
			for (const other of others) {
				let common = 0;
				for (const word of words) if (other.has(word)) common++;
				max = Math.max(max, common / (words.size + other.size - common));
			}
			return max;
		}
		const a = similarity(known),
			b = similarity(selected);
		if (a >= 0.85 || b >= 0.85) return false;
		maxHistorical = Math.max(maxHistorical, a);
		maxWithin = Math.max(maxWithin, b);
		owners.add(owner);
		repositories.add(repo);
		packages.add(pkg);
		ids.add(releaseId);
		bodies.add(sha);
		templates.add(template);
		selected.push(words);
		return true;
	}
	return { admit, summary: () => ({ history, selected: selected.length, maxHistorical, maxWithin }) };
}

function verify(e: Item, i: number) {
	const { id, repository, packageName, release, provenance: p, installedVersion, targetVersion } = e;
	assert.equal(id, `G${String(i + 1).padStart(3, "0")}`);
	assert.equal(release.repository, repository);
	assert.equal(release.releaseUrl, `https://github.com/${repository}/releases/tag/${release.tagName}`);
	assert.equal(
		p.source.toLowerCase(),
		`https://api.github.com/repos/${repository.toLowerCase()}/releases/${release.releaseId}`,
	);
	assert.equal(p.registry, `https://registry.npmjs.org/${packageName.replace("/", "%2F")}`);
	assert(semver.gt(targetVersion, installedVersion) && [targetVersion, `v${targetVersion}`].includes(release.tagName));
	assert(p.previousTime < p.targetTime && p.targetTime < cutoff && release.publishedAt < cutoff);
	assert(eligibleText(release.rawBody));
	assert.equal(hash(release.rawBody), p.bodyHash);
}

export function loadInputs() {
	const items: Item[] = JSON.parse(readFileSync(inputs, "utf8"));
	const audit = guard();
	assert.equal(items.length, 200);
	const {
		rows,
		summary,
	}: {
		rows: { rank: string; selected: string; packageName: string; repository: string; hashes: string[] }[];
		summary: ReturnType<typeof audit.summary>;
	} = JSON.parse(readFileSync(screen, "utf8"));
	const pool = candidates();
	assert.deepEqual(
		rows.map((r) => r.rank),
		pool.slice(0, rows.length).map(rank),
	);
	const accepted = rows.filter((r) => r.selected);
	assert.equal(accepted.length, 200);
	const samples = items.map((item, i): Sample => {
		verify(item, i);
		const { id, repository, packageName, installedVersion, targetVersion, release } = item;
		const row = accepted[i];
		assert(
			row.selected === id &&
				row.repository.toLowerCase() === repository.toLowerCase() &&
				row.packageName === packageName &&
				row.hashes.includes(hash(release.rawBody)),
		);
		assert(audit.admit(item), "holdout overlap");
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
	});
	assert.deepEqual(audit.summary(), summary);
	return { items, samples, summary };
}

if (import.meta.main) {
	const [action, ...extra] = process.argv.slice(2);
	assert(!extra.length && (action === "--preview" || action === "--lock"));
	checkHost();
	const audit = guard();
	const rows = [];
	const items: Item[] = [];
	const outcomes: Record<string, number> = {};
	for (const source of candidates()) {
		const path = join(cache, `${rank(source)}.json`);
		if (!existsSync(path)) break;
		const data: Screened = JSON.parse(readFileSync(path, "utf8"));
		assert.equal(source.repository, data.repository);
		assert.equal(source.packageName, data.packageName);
		let selected = "";
		for (const e of data.eligible) {
			assert(e.repository.toLowerCase() === data.repository.toLowerCase() && e.packageName === data.packageName);
			if (e.provenance.targetTime >= cutoff || !audit.admit(e)) continue;
			selected = `G${String(items.length + 1).padStart(3, "0")}`;
			const item = { id: selected, ...e };
			verify(item, items.length);
			items.push(item);
			break;
		}
		const { repository, packageName, outcome } = data;
		rows.push({
			repository,
			packageName,
			rank: rank(source),
			outcome,
			hashes: data.eligible.map((e) => e.provenance.bodyHash),
			selected,
		});
		outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
		if (items.length === 200) break;
	}
	const summary = audit.summary();
	console.log(rows.length, summary, outcomes);
	if (action === "--lock") {
		assert.equal(items.length, 200);
		const save = (path: string, data: object) =>
			writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", flush: true });
		save(screen, { at: new Date().toISOString(), summary, outcomes, rows });
		save(inputs, items);
		loadInputs();
	}
}
