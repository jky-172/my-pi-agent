// Rebuild the answer-free candidate handoff from public title, archive and registry projections.
import assert from "node:assert/strict";
import { join } from "node:path";
import semver from "semver";
import { safeRead } from "../../../src/tools/project.ts";
import { base, publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { grants, ids, taskFor } from "./cases.ts";
import { type Coordinate, groupUpgrades, pendingSlots } from "./screen-groups.ts";

type Search = {
	source: string;
	query: string;
	title: string;
	author: string;
	createdAt: string;
	commit?: {
		repo: string;
		upgrade: string;
		parents?: string[];
		commits: number;
		changed: number;
		createdAt: string;
		author: string;
	};
};
type Side = {
	sha: string;
	archive: string;
	manifest: string | null;
	lock: string | null;
	direct: Record<string, [string, string]>;
	rootVersion: string | null;
	integrity: string | null;
	lockVersion: number | null;
	mixed: string[];
	workspaces: boolean;
	license: string | null;
	licenses: Record<string, string>;
	checks: Record<string, string>;
	tsconfig: string | null;
};
type Metadata = {
	source: string;
	registry?: { package: string; version: string; license: string; repository?: { url: string }; integrity: string };
	before?: Side;
	after?: Side;
	changes?: string[];
	otherManifestChanges?: boolean;
	error?: string;
};
type Candidate = Coordinate & {
	cutoff: string;
	source: string;
	sha: string;
	upgrade: string;
	license: string;
	direct: string;
	check: string;
	evidence: string;
};

const dir = join(base, "week-3/screen");
const experiments = join(base, "..");
const pinned = {
	"npm-p0/week-3/screen/handoff.json": "13b874b3f8eba3e089784b2bab6726ca66da78090065eb022d8396b6279bb3b0",
	"npm-p0/week-3/search.json": "1a001fcd9819e48dcd689ea7f69c23cb71ced8fbc14f3afe7cb10c3cdf249914",
	"npm-p0/week-3/selection.md": "b03dad1feee92e25a889e827a2047025499d36a8d64ae82c89ad04cdd8ae91ef",
	"npm-p0/week-3/screen/followup.jsonl": "53741dab411c14ea6363e5706af2eeb7b332878628d0c3575409c035b148e8af",
	"npm-p0/week-3/screen/public-tests.jsonl": "8fd91f5df949fa2690112e2302e92845f2842718f10f06a9624a2c615973f014",
	"npm-p0/week-3/screen/identity.jsonl": "cef5b5110b257aa8022d3f3c355cb8f89bc54f0cc61968d3c932fea38cbdcf2a",
	"npm-p0/week-3/screen/criteria.md": "1e8049fb142b76c096d5c5f6481885713fdfd26ecb6d27ea9dcf0fe9953af08e",
	"npm-p0/week-3/screen/titles.jsonl": "c6385a20dad9b9b01f1daa8d561bb0c843e993fc103474eb2c13da7ced3f9bb8",
	"npm-p0/week-3/screen/metadata.jsonl": "0cb8173f550dad5f5572388fbfb7db66f6335469ec1cf2bb6775977d95b4e32b",
	"npm-p0/week-3/screen/retry.jsonl": "e699a15bdcee656304d9ba87aa5871f3cf82f0466d9323f8bdfc379fc555bc80",
	"npm-p0/registration/candidates.jsonl": "63258a363d70ab5db6e77235ba9f306bfb99b16d5cbef934f9ada7371b491374",
	"npm-p0/registration/source.json": "544e995744a740669758c22b18f8f5d5e38f410c5282854c3cccebe60c95da6d",
	"flash-200/history.json": "f9c86f628d4396f72a2a28b03df7919f3095dbdfad9227a5897e06b02bcd09bc",
	"flash-200/screening.json": "b31b920dfefaffdf64f29dbdcf3aac8218427fd6ec0f2ba8d417450177d2c475",
	"flash-c8-200/screening.json": "63570e25e80f12bd6d29b2d558b491579ec25ff84e434a6c37c8b3e0e1dc604b",
};

function historicalSources() {
	const history: { repositories: string[]; packages: string[] } = JSON.parse(
		safeRead(experiments, "flash-200/history.json"),
	);
	type Row = { repository: string; packageName: string };
	const first: { screening: Row[] } = JSON.parse(safeRead(experiments, "flash-200/screening.json"));
	const second: { rows: Row[] } = JSON.parse(safeRead(experiments, "flash-c8-200/screening.json"));
	const repositories = new Set(history.repositories);
	const packages = new Set(history.packages);
	for (const item of [...first.screening, ...second.rows]) {
		repositories.add(item.repository.toLowerCase());
		packages.add(item.packageName.toLowerCase());
	}
	return { repositories, packages };
}

// Even a title-only hit during development now suspends a candidate. It does not imply an answer was seen.
function developmentExposure(candidates: Candidate[], prior: ReturnType<typeof historicalSources>) {
	const search: { titles: Record<string, [string, string, string][]> } = JSON.parse(
		safeRead(base, "week-3/search.json"),
	);
	const titles = Object.values(search.titles)
		.flat()
		.map(([url, title]) => {
			const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(url)?.[1].toLowerCase();
			assert(repo, "development_search_url");
			const migration = /\bbump ((?:@[\w.-]+\/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)\b/i.exec(title);
			return { url, repo, migration };
		});
	const repositories = [...new Set(titles.map((t) => t.repo))].sort();
	for (const repo of repositories) prior.repositories.add(repo);
	const overlaps = candidates.flatMap((c) => {
		const sameRepo = titles
			.filter((t) => t.repo === c.repo.toLowerCase() || t.repo === c.upstream.toLowerCase())
			.map((t) => t.url);
		const sameMigration = titles
			.filter(
				({ migration: m }) =>
					m && m[1].toLowerCase() === c.package.toLowerCase() && m[2] === c.from && m[3] === c.to,
			)
			.map((t) => t.url);
		if (!sameRepo.length && !sameMigration.length) return [];
		return [{ id: c.id, sameRepo, sameMigration }];
	});
	return { titles: titles.length, repositories, overlaps };
}

type PublicTests = {
	source: string;
	sha: string;
	tree: string;
	jsTests: number;
	first: { path: string; blob: string };
};

function inherited(): Candidate {
	const r: Omit<Candidate, "exposure" | "check" | "cutoff"> & { publicCheck: { path: string } } = JSON.parse(
		safeRead(base, "registration/candidates.jsonl"),
	);
	const evidence = JSON.parse(safeRead(base, "registration/source.json"));
	assert.deepEqual(evidence.parents, [r.sha]);
	assert.equal(evidence.head, r.upgrade);
	assert.equal(evidence.upstream.repository, r.upstream);
	assert.equal(evidence.old.version, r.from);
	assert.equal(evidence.target.version, r.to);
	assert.equal(evidence.tree.onlyChange, "package-lock.json");
	assert(evidence.tree.unchangedBlobs[r.publicCheck.path]);
	const { id, repo, upstream, source, sha, upgrade, from, to, license, direct } = r;
	return {
		id,
		repo,
		upstream,
		source,
		sha,
		upgrade,
		from,
		to,
		license,
		direct,
		package: r.package,
		exposure: "metadata",
		cutoff: "2023-09-12T09:31:13Z",
		check: r.publicCheck.path,
		evidence: "../../registration/source.json",
	};
}

type Identity = {
	source: string;
	blob: string;
	hash: string;
	license: string | null;
	createdAt: string;
	upgrade: { date: string; author: string };
	before: { date: string };
};
type Assessment = { kind: "excluded"; reason: string } | { kind: "eligible"; candidate: Candidate };
function assess(
	id: string,
	row: Search,
	meta: Metadata | undefined,
	identity: Identity | undefined,
	tests: PublicTests | undefined,
): Assessment {
	const { source, commit } = row;
	const match = /\bbump ((?:@[\w.-]+\/)?[\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)$/i.exec(row.title);
	if (!match) return { kind: "excluded", reason: "title_or_subdirectory" };
	const [, name, from, to] = match;
	if (!semver.valid(from) || !semver.valid(to) || !semver.gt(to, from))
		return { kind: "excluded", reason: "not_stable_upgrade" };
	if (!commit || commit.commits !== 1 || commit.changed > 2 || commit.parents?.length !== 1)
		return { kind: "excluded", reason: "commit_scope" };
	const { repo, upgrade, parents } = commit;
	assert(source.startsWith(`https://github.com/${repo}/pull/`));
	assert.equal(commit.createdAt, row.createdAt);
	assert.equal(commit.author, row.author);
	const [sha] = parents;
	for (const ref of [sha, upgrade]) assert.match(ref, /^[a-f0-9]{40}$/);
	assert(meta, "missing_archive_record");
	if (meta.error) return { kind: "excluded", reason: meta.error };
	const { before, after, registry } = meta;
	assert(before && registry && before.sha === sha);
	if (registry.package !== name || registry.version !== to) return { kind: "excluded", reason: "registry_mismatch" };
	const upstream = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(registry.repository?.url ?? "")?.[1];
	if (!upstream) return { kind: "excluded", reason: "unknown_upstream" };
	if (before.mixed.length || before.workspaces)
		return { kind: "excluded", reason: "multiple_roots_or_unsupported_config" };
	if (!before.manifest || !before.lock) return { kind: "excluded", reason: "missing_root" };
	if (!after || after.sha !== upgrade || after.mixed.length || after.workspaces || !after.manifest || !after.lock)
		return { kind: "excluded", reason: "target_or_old_version" };
	const direct = Object.keys(before.direct)[0];
	for (const [side, version] of [
		[before, from],
		[after, to],
	] as const) {
		if ((side.lockVersion !== 2 && side.lockVersion !== 3) || side.rootVersion !== version || !side.integrity)
			return { kind: "excluded", reason: "lock_mismatch" };
		if (
			Object.keys(side.direct).length !== 1 ||
			!side.direct[direct] ||
			side.direct[direct][0] !== side.direct[direct][1] ||
			!semver.satisfies(version, side.direct[direct][0])
		)
			return { kind: "excluded", reason: "direct_dependency" };
	}
	if (after.integrity !== registry.integrity) return { kind: "excluded", reason: "target_integrity" };
	if (
		meta.otherManifestChanges ||
		!meta.changes?.includes("package-lock.json") ||
		meta.changes.some((n) => n !== "package-lock.json" && n !== "package.json")
	)
		return { kind: "excluded", reason: "other_changes" };
	const license = identity?.license;
	if (!identity || identity.hash !== before.licenses.LICENSE || (before.license && license !== before.license))
		return { kind: "excluded", reason: "license_pending" };
	assert.equal(identity.upgrade.author, row.author);
	assert.equal(identity.createdAt, row.createdAt);
	assert(identity.upgrade.date >= identity.before.date && identity.upgrade.date < "2026");
	if (
		!license ||
		license === "UNLICENSED" ||
		!registry.license ||
		registry.license === "UNLICENSED" ||
		!Object.keys(before.licenses).length
	)
		return { kind: "excluded", reason: "license_pending" };
	let check = "tsconfig.json";
	if (!before.tsconfig) {
		if (!before.checks.test || before.checks.test.includes("no test specified") || !tests)
			return { kind: "excluded", reason: "check_pending" };
		assert(tests.sha === sha && tests.jsTests > 0);
		assert.match(tests.first.path, /\.(?:test|spec)\.js$/);
		assert.match(tests.first.blob, /^[a-f0-9]{40}$/);
		check = tests.first.path;
	}
	return {
		kind: "eligible",
		candidate: {
			id,
			source,
			repo,
			upstream,
			sha,
			upgrade,
			package: name,
			from,
			to,
			direct,
			license,
			check,
			exposure: "metadata",
			evidence: "metadata.jsonl + retry.jsonl",
			cutoff: identity.upgrade.date,
		},
	};
}

function readRows<T>(file: string): T[] {
	return safeRead(dir, file)
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
}

type Followup = { source: string } & (
	| { problem: "curl_22"; files: string[] }
	| {
			problem: "curl_63" | "archive_unsupported";
			truncated: boolean;
			nonRegular: string[];
			mixed: string[];
			bytes: number;
	  }
	| { problem: "check_pending"; truncated: boolean; paths: string[] }
);

// Confirm the underlying eligibility problem without interpreting HTTP status as a project failure.
function verifyFollowup(audit: { source: string; reason: string }[]) {
	const rows = readRows<Followup>("followup.jsonl");
	const reasons = new Set(["curl_22", "curl_63", "archive_unsupported", "check_pending"]);
	assert.deepEqual(
		rows.map(({ source, problem }) => ({ source, reason: problem })),
		audit.filter((r) => reasons.has(r.reason)).map(({ source, reason }) => ({ source, reason })),
	);
	for (const row of rows) {
		switch (row.problem) {
			case "curl_22":
				assert(row.files.length && !row.files.includes("package-lock.json"));
				break;
			case "curl_63":
				assert(!row.truncated && (row.mixed.length || row.bytes > 128 * 1024 * 1024));
				break;
			case "archive_unsupported":
				assert(!row.truncated && row.nonRegular.length);
				break;
			case "check_pending":
				assert(!row.truncated && !row.paths.some((n) => /(?:test|spec|tsconfig)/i.test(n)));
				break;
		}
	}
}

function buildScreen() {
	for (const [file, expected] of Object.entries(pinned))
		assert.equal(hash(safeRead(experiments, file)), expected, file);
	const prior = historicalSources();
	const titles = readRows<Search>("titles.jsonl");
	const initial = readRows<Metadata>("metadata.jsonl");
	const retries = readRows<Metadata>("retry.jsonl");
	assert.deepEqual(
		initial.map((r) => r.source),
		titles.filter((r) => r.commit?.parents?.length === 1).map((r) => r.source),
	);
	assert.deepEqual(
		retries.map((r) => r.source),
		initial.filter((r) => r.error === "curl_35").map((r) => r.source),
	);
	const metadata = new Map([...initial, ...retries].map((r) => [r.source, r]));
	const identities = new Map(readRows<Identity>("identity.jsonl").map((r) => [r.source, r]));
	const checks = new Map(readRows<PublicTests>("public-tests.jsonl").map((r) => [r.source, r]));
	const seen = new Set<string>();
	const candidates = [inherited()];
	const audit = titles.map((row, i) => {
		assert.equal(row.author, "dependabot[bot]");
		assert.match(row.source, /^https:\/\/github\.com\/(?!actions\/)[\w.-]+\/[\w.-]+\/pull\/\d+$/i);
		assert(row.createdAt >= "2024" && row.createdAt < "2026");
		const id = `pr-${String(i + 1).padStart(3, "0")}`;
		const source = row.source.toLowerCase();
		if (seen.has(source)) return { id, source: row.source, reason: "duplicate_pr" };
		seen.add(source);
		const assessment = assess(id, row, metadata.get(row.source), identities.get(row.source), checks.get(row.source));
		if (assessment.kind === "excluded") return { id, source: row.source, reason: assessment.reason };
		const outcome = assessment.candidate;
		if (
			candidates.some(
				(c) =>
					c.repo.toLowerCase() === outcome.repo.toLowerCase() &&
					c.sha === outcome.sha &&
					c.package === outcome.package &&
					c.from === outcome.from &&
					c.to === outcome.to,
			)
		)
			return { id, source: row.source, reason: "duplicate_coordinate" };
		candidates.push(outcome);
		return { id, source: row.source, reason: "eligible" };
	});
	verifyFollowup(audit);
	const development = ids.map((id): Coordinate => {
		const { repo, upstream, packageName, from, to, knownAnswer } = taskFor(id, grants).info;
		return { id, repo, upstream, package: packageName, from, to, exposure: knownAnswer ? "known" : "development" };
	});
	const exposure = developmentExposure(candidates, prior);
	const searchIds = new Set(exposure.overlaps.map((row) => row.id));
	const groups = groupUpgrades([...development, ...candidates], { ...prior, searchIds });
	const handoff = pendingSlots(candidates, groups);
	const assigned = new Set(handoff.slots.map((s) => s.candidate?.id));
	const reasons: Record<string, number> = {};
	for (const row of audit) {
		if (row.reason === "eligible") {
			const group = groups.find((g) => g.id === row.id);
			assert(group);
			if (group.developmentOnly) row.reason = "development_only";
			else if (!assigned.has(row.id)) row.reason = "quota";
		}
		reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
	}
	const summary = {
		queries: new Set(titles.map((t) => t.query)).size,
		retrieved: titles.length,
		distinct: seen.size,
		commitsChecked: titles.filter((t) => t.commit).length,
		sourcesAttempted: initial.length,
		tlsRetries: retries.length,
		pairedArchives: [...metadata.values()].filter((m) => m.after).length,
		reasons,
		screenedOut: seen.size - (reasons.eligible ?? 0),
		newPending: reasons.eligible ?? 0,
		inheritedPending: Number(assigned.has(candidates[0].id)),
		suspended: candidates.filter((c) => !assigned.has(c.id)).map((c) => c.id),
		history: { repositories: prior.repositories.size, packages: prior.packages.size },
		pending: handoff.filled,
		libraries: Object.keys(handoff.libraries).length,
		missingLibraries: handoff.missingLibraries,
		vacancies: handoff.vacancies,
		signed: 0,
		frozen: false,
	};
	return {
		version: 2,
		exposure,
		summary,
		audit,
		development,
		candidates,
		groups,
		handoff,
		formal: {
			planned: 24,
			minimumLibraries: 8,
			maxPerLibrary: 3,
			unsigned: { regressions: 10, checkedPasses: 10, insufficient: 4, completeCallPositives: 8 },
			pending: ["more_candidates", "independent_custody", "assertion_review", "owner_approval", "budget"],
			frozen: false,
		},
	};
}

/** Recompute selection, connected groups and quota gaps. This path never loads predictions or labels. */
export function verifyScreen() {
	const rebuilt = buildScreen();
	assert.deepEqual(JSON.parse(safeRead(dir, "handoff-v2.json")), rebuilt, "handoff_changed");
	return rebuilt.summary;
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	assert(args.length === 1 && (args[0] === "--register" || args[0] === "--verify"));
	if (args[0] === "--register") publish(dir, "handoff-v2.json", buildScreen());
	console.log(verifyScreen());
}
