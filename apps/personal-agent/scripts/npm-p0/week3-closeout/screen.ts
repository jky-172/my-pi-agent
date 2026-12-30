// Rebuild the answer-free queue from pinned public metadata and all prior development exposures.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { verifyScreen } from "../week3/screen.ts";
import { type Coordinate, groupUpgrades, pendingSlots } from "../week3/screen-groups.ts";

const root = join(import.meta.dirname, "../../../experiments/npm-p0");
const old = join(root, "week-3");
export const batch = join(root, "week-3-closeout/w3c-1");

type Side = {
	sha: string;
	archive: string;
	lock: string;
	lockVersion: number;
	version: string;
	integrity: string;
	direct: string;
	spec: string;
	check: string;
	checkDigest: string;
	declared: string | null;
	licenses: Record<string, [string, string]>;
};
type Tree = {
	id: string;
	errors: string[];
	metadata?: {
		before: Side;
		after: Side;
		registry: { name: string; version: string; repository: string; license: string; integrity: string }[];
		transitive: string[];
		changed: string[];
	};
};
type Search = {
	source: string;
	title: string;
	author: string;
	query: string;
	createdAt: string;
	error?: string;
	commit?: {
		repo: string;
		sha: string;
		upgrade: string;
		parents?: string[];
		date: string;
		author: string;
		commits: number;
		changed: number;
	};
};
type Entry = Coordinate & { source: string; sha: string; upgrade: string; cutoff: string };
export type Candidate = Entry & {
	license: string;
	check: string;
	sourceDigest: string;
	oldLock: string;
	targetLock: string;
	oldIntegrity: string;
	targetIntegrity: string;
	checkDigest: string;
	transitive: number;
};

export function sha(data: string | Buffer) {
	return createHash("sha256").update(data).digest("hex");
}

function read<T>(base: string, name: string): T {
	return JSON.parse(readFileSync(join(base, name), "utf8"));
}

function lines<T>(file: string): T[] {
	return readFileSync(file, "utf8")
		.trimEnd()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line));
}

function github(url: string) {
	return /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1]?.toLowerCase();
}

type Historical = { repository: string; packageName: string };

function exposure(previous: string[]) {
	const past = read<{ repositories: string[]; packages: string[] }>(root, "../flash-200/history.json");
	const repositories = new Set([...past.repositories, ...previous].map((s) => s.toLowerCase()));
	const packages = new Set(past.packages.map((s) => s.toLowerCase()));
	const releases = [
		...read<{ screening: Historical[] }>(root, "../flash-200/screening.json").screening,
		...read<{ rows: Historical[] }>(root, "../flash-c8-200/screening.json").rows,
	];
	for (const item of releases) {
		repositories.add(item.repository.toLowerCase());
		packages.add(item.packageName.toLowerCase());
	}
	const later = [];
	for (const study of ["transfer", "claims", "fields", "context", "entries", "bindings"]) {
		const dir = join(old, study, "evidence");
		for (const file of readdirSync(dir).sort()) {
			const item = read<{ metadata?: string }>(dir, file);
			if (!item.metadata) continue;
			const data: { name: string; repository?: { url?: string } } = JSON.parse(item.metadata);
			const repo = github(data.repository?.url ?? "");
			if (repo) repositories.add(repo);
			packages.add(data.name.toLowerCase());
			later.push({ study, file, repo: repo ?? null, name: data.name });
		}
	}
	return { repositories, packages, later };
}

function project(id: string, row: Search): Entry | string {
	const match = /\bbump ((?:@[\w.-]+\/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)$/i.exec(row.title);
	if (!match) return "title";
	const [, name, from, to] = match;
	const c = row.commit;
	if (row.error) return row.error;
	if (!c || c.author !== "dependabot[bot]" || c.commits !== 1 || c.changed > 2 || c.parents?.length !== 1)
		return "commit_scope";
	assert.equal(row.author, c.author);
	assert.equal(c.sha, c.upgrade);
	assert.match(c.upgrade, /^[a-f0-9]{40}$/);
	assert.match(c.parents[0], /^[a-f0-9]{40}$/);
	assert(row.source.startsWith(`https://github.com/${c.repo}/pull/`));
	assert(row.createdAt >= "2024" && row.createdAt < "2026" && Number.isFinite(Date.parse(c.date)));
	return {
		id,
		package: name,
		repo: c.repo,
		sha: c.parents[0],
		source: row.source,
		from,
		to,
		exposure: "metadata",
		upgrade: c.upgrade,
		cutoff: c.date,
		upstream: "",
	};
}

function qualify(r: Entry, tree: Tree): Candidate | string {
	if (!tree.metadata) return tree.errors.at(-1) ?? "missing_archive";
	const { before, after, registry, transitive, changed } = tree.metadata;
	assert.equal(before.sha, r.sha);
	assert.equal(after.sha, r.upgrade);
	assert(
		changed.includes("package-lock.json") && changed.every((s) => s === "package.json" || s === "package-lock.json"),
	);
	if (!semver.gt(r.to, r.from) || before.direct !== after.direct) return "direct_change";
	const upstream = github(registry[1].repository);
	if (
		!upstream ||
		github(registry[0].repository) !== upstream ||
		(r.upstream && r.upstream.toLowerCase() !== upstream)
	)
		return "repository_review";
	for (const [side, version, npm] of [
		[before, r.from, registry[0]],
		[after, r.to, registry[1]],
	] as const) {
		if (
			![2, 3].includes(side.lockVersion) ||
			side.version !== version ||
			!semver.satisfies(version, side.spec) ||
			npm.name !== r.package ||
			npm.version !== version ||
			!side.integrity ||
			side.integrity !== npm.integrity
		)
			return "lock_or_registry";
		if (!npm.license || npm.license === "UNLICENSED") return "registry_license";
	}
	const license = Object.values(before.licenses)[0]?.[0];
	if (!license || (before.declared && license !== before.declared)) return "license_review";
	if (!before.check || after.checkDigest !== before.checkDigest) return "check_review";
	return {
		id: r.id,
		repo: r.repo,
		package: r.package,
		from: r.from,
		to: r.to,
		upstream,
		source: r.source,
		sha: r.sha,
		upgrade: r.upgrade,
		cutoff: r.cutoff,
		exposure: "metadata",
		license,
		check: before.check,
		checkDigest: before.checkDigest,
		sourceDigest: before.archive,
		oldLock: before.lock,
		targetLock: after.lock,
		oldIntegrity: before.integrity,
		targetIntegrity: after.integrity,
		transitive: transitive.length,
	};
}

/** Recheck the historical handoff, then group the combined queue before allocating any slots. */
export function rebuild(rounds: number) {
	verifyScreen();
	const prior = read<{
		exposure: { repositories: string[] };
		handoff: { slots: { candidate: null | { id: string } }[] };
		development: Coordinate[];
		candidates: Entry[];
		audit: { source: string }[];
	}>(old, "screen/handoff-v2.json");
	const selected = new Set(prior.handoff.slots.map((s) => s.candidate?.id));
	const candidates: Candidate[] = [];
	const audit: { id: string; source: string; reason: string }[] = [];
	const seen = new Set(prior.audit.map((r) => r.source.toLowerCase()));
	const files: Record<string, string> = {};
	for (let n = 0; n <= rounds; n++) {
		const name = `trees-${n}.jsonl`;
		const trees = lines<Tree>(join(batch, name));
		const byId = new Map(trees.map((t) => [t.id, t]));
		assert.equal(byId.size, trees.length);
		for (const retry of [`trees-retry-${n}.jsonl`, `trees-retry-retry-${n}.jsonl`]) {
			if (!existsSync(join(batch, retry))) break;
			const rows = lines<Tree>(join(batch, retry));
			assert.deepEqual(
				rows.map((r) => r.id),
				[...byId.values()].filter((r) => !r.metadata && r.errors.at(-1) === "curl_35").map((r) => r.id),
				"retry_scope",
			);
			for (const row of rows) byId.set(row.id, row);
			files[retry] = sha(readFileSync(join(batch, retry)));
		}
		function consider(id: string, source: string, record: Entry | string) {
			const tree = byId.get(id);
			byId.delete(id);
			const decision = (reason: string) => audit.push({ id, source, reason });
			if (n && seen.has(source.toLowerCase())) return decision("duplicate_url");
			seen.add(source.toLowerCase());
			if (typeof record === "string") return decision(record);
			assert(tree, "missing_fetch");
			const candidate = qualify(record, tree);
			if (typeof candidate === "string") return decision(candidate);
			if (
				candidates.some(
					(c) =>
						c.repo.toLowerCase() === candidate.repo.toLowerCase() &&
						c.sha === candidate.sha &&
						c.package === candidate.package &&
						c.from === candidate.from &&
						c.to === candidate.to,
				)
			)
				return decision("duplicate_coordinate");
			candidates.push(candidate);
			return decision("pending");
		}
		if (n === 0) {
			for (const c of prior.candidates) if (selected.has(c.id)) consider(c.id, c.source, c);
		} else {
			const file = `search-${n}.jsonl`;
			const items = lines<Search>(join(batch, file));
			assert(items.length <= 96);
			for (const [i, item] of items.entries()) {
				const id = `r${n}-${i + 1}`;
				consider(id, item.source, project(id, item));
			}
			files[file] = sha(readFileSync(join(batch, file)));
		}
		assert.equal(byId.size, 0);
		files[name] = sha(readFileSync(join(batch, name)));
	}
	files["criteria.md"] = sha(readFileSync(join(batch, "criteria.md")));
	const history = exposure(prior.exposure.repositories);
	const titles = read<{ titles: Record<string, string[][]> }>(old, "search.json");
	const migrations = Object.values(titles.titles)
		.flat()
		.map(([, title]) => /\bbump ((?:@[\w.-]+\/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)\b/i.exec(title))
		.filter((m) => m !== null);
	const searchIds = new Set(
		candidates
			.filter((c) =>
				migrations.some((m) => m[1].toLowerCase() === c.package.toLowerCase() && m[2] === c.from && m[3] === c.to),
			)
			.map((c) => c.id),
	);
	const blocked = prior.candidates
		.filter((c) => !selected.has(c.id))
		.map((c) => ({ ...c, exposure: "development" as const }));
	const groups = groupUpgrades([...prior.development, ...blocked, ...candidates], { ...history, searchIds });
	const handoff = pendingSlots(candidates, groups);
	const queue = candidates.filter((c) => !groups.find((g) => g.id === c.id)?.developmentOnly);
	const counts = Map.groupBy(queue, (c) => c.upstream);
	const capacity = [...counts.values()].reduce((sum, rows) => sum + Math.min(rows.length, 3), 0);
	for (const row of audit) {
		if (row.reason !== "pending") continue;
		if (!queue.some((c) => c.id === row.id)) row.reason = "development_only";
		else if (!handoff.slots.some((s) => s.candidate?.id === row.id)) row.reason = "reserve";
	}
	const reasons = Object.fromEntries(
		[...Map.groupBy(audit, (r) => r.reason)].map(([key, list]) => [key, list.length]),
	);
	const summary = {
		rounds,
		reviewed: audit.length,
		libraries: counts.size,
		queue: queue.length,
		capacity,
		filled: handoff.filled,
		vacancies: handoff.vacancies,
		reasons,
	};
	return {
		summary,
		files,
		audit,
		groups,
		handoff,
		queue,
		history: { repositories: history.repositories.size, packages: history.packages.size, later: history.later },
	};
}

export function firstRound() {
	const raw = readFileSync(join(batch, "queue.json"));
	assert.equal(sha(raw), "caf3eb8a63b6012a8ea0f0c2634e5ba87603c770103f85ada3b0f499e74d48f8");
	const result = rebuild(1);
	assert.deepEqual(JSON.parse(raw.toString("utf8")), result);
	return result;
}

if (import.meta.main) {
	const [mode, ...args] = process.argv.slice(2);
	assert(!args.length);
	const result = rebuild(1);
	const file = join(batch, "queue.json");
	if (mode === "register") writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`, { flag: "wx", flush: true });
	else if (mode === "verify") assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), result);
	else assert.equal(mode, "preview");
	console.log(result.summary);
}
