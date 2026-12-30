// Apply the frozen short-note sampling rules to a separate public metadata cache.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import semver from "semver";
import { eligibleText, hash, type Screened, type Source } from "../holdout/screen.ts";
import { candidates, rank as ordering, prior } from "./frame.ts";
import { cache, checkHost, root } from "./host-lock.ts";

type Release = {
	id: number;
	body: string | null;
	draft: boolean;
	prerelease: boolean;
	published_at: string;
	html_url: string;
	tag_name: string;
	author: { login: string };
};
type Meta = { repository?: { url?: string } | string; gitHead?: string; license?: string };
type Pack = { name: string; versions: Record<string, Meta>; time: Record<string, string> };

async function get<T>(url: string): Promise<T> {
	const headers: Record<string, string> = { "user-agent": "personal-agent-public-study", accept: "application/json" };
	if (url.startsWith("https://api.github.com/repos/") && process.env.GITHUB_TOKEN)
		headers.authorization = `Bearer ${process.env.GITHUB_TOKEN.trim()}`;
	for (let attempt = 0; ; attempt++) {
		try {
			const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(25000) });
			if (!response.ok) {
				await response.body?.cancel();
				throw new Error(`http_${response.status}`);
			}
			return (await response.json()) as T;
		} catch (e) {
			if (attempt || (e instanceof Error && /^http_4/.test(e.message))) throw e;
			await delay(1300);
		}
	}
}

function matches(meta: Meta, repo: string) {
	const field = meta.repository;
	const url = typeof field === "string" ? field : field?.url;
	return (
		url
			?.toLowerCase()
			.replace(/\.git\/?$|\/$/, "")
			.replace(/^.*github\.com[/:]|^github:/, "") === repo.toLowerCase()
	);
}

const stable = /^\d+\.\d+\.\d+$/;
async function screen(source: Source): Promise<Screened> {
	const { repository, packageName } = source;
	const registry = `https://registry.npmjs.org/${packageName.replace("/", "%2F")}`;
	const api = `https://api.github.com/repos/${repository}/releases`;
	const result: Screened = { ...source, outcome: "no_short_note", eligible: [] };
	let phase = "releases";
	try {
		const list = await get<Release[]>(`${api}?per_page=100`);
		const collectedAt = new Date().toISOString();
		const notes = list
			.filter(
				(r) =>
					!r.draft &&
					!r.prerelease &&
					r.published_at &&
					r.published_at < "2026-12-16T00:00:00Z" &&
					stable.test(r.tag_name.replace(/^v/, "")) &&
					r.body &&
					eligibleText(r.body) &&
					r.html_url.toLowerCase() ===
						`https://github.com/${repository.toLowerCase()}/releases/tag/${r.tag_name.toLowerCase()}`,
			)
			.sort((a, b) => b.published_at.localeCompare(a.published_at) || b.id - a.id);
		if (!notes.length) return result;
		phase = "registry";
		const pack = await get<Pack>(registry);
		assert.equal(pack.name, packageName);
		const versions = Object.keys(pack.versions)
			.filter((v) => stable.test(v) && semver.valid(v) && pack.time[v])
			.sort(semver.rcompare);
		for (const note of notes) {
			const targetVersion = note.tag_name.replace(/^v/, "");
			const meta = pack.versions[targetVersion];
			if (
				!meta ||
				!matches(meta, repository) ||
				!pack.time[targetVersion] ||
				!semver.valid(targetVersion) ||
				typeof meta.license !== "string" ||
				/unlicensed|see license/i.test(meta.license)
			)
				continue;
			const installedVersion = versions.find(
				(v) => semver.lt(v, targetVersion) && pack.time[v] < pack.time[targetVersion],
			);
			if (!installedVersion || !matches(pack.versions[installedVersion], repository)) continue;
			const rawBody = note.body;
			assert(rawBody);
			const canonical = note.html_url.split("/").slice(3, 5).join("/");
			result.eligible.push({
				packageName,
				repository: canonical,
				installedVersion,
				targetVersion,
				release: {
					releaseId: note.id,
					tagName: note.tag_name,
					releaseUrl: note.html_url,
					rawBody,
					publishedAt: note.published_at,
					collectedAt,
					repository: canonical,
				},
				provenance: {
					publisher: note.author.login,
					license: meta.license,
					previousTime: pack.time[installedVersion],
					targetTime: pack.time[targetVersion],
					gitHead: meta.gitHead ?? null,
					registry,
					source: `${api}/${note.id}`,
					bodyHash: hash(rawBody),
				},
			});
			if (result.eligible.length === 5) break;
		}
		result.outcome = result.eligible.length ? "eligible" : "no_verified_interval";
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		result.outcome = `${phase}_${/^http_\d+$/.test(message) ? message : "unavailable"}`;
	}
	return result;
}

export async function collect(pool: Source[]) {
	const old = prior();
	mkdirSync(cache, { recursive: true });
	const queue = pool
		.filter(
			(s) =>
				!old.owners.has(s.repository.toLowerCase().split("/")[0]) && !old.packages.has(s.packageName.toLowerCase()),
		)
		.sort((a, b) => ordering(a).localeCompare(ordering(b)));
	const outcomes: Record<string, number> = {};
	let cursor = 0,
		done = 0;
	async function worker() {
		while (cursor < queue.length) {
			const { repository, packageName } = queue[cursor++];
			const source = { repository, packageName };
			assert(/^[\w.-]+\/[\w.-]+$/.test(source.repository) && !source.repository.includes(".."));
			assert(/^(?:@[\w.-]+\/)?[\w.-]+$/.test(source.packageName) && !source.packageName.includes(".."));
			const file = join(cache, `${ordering(source)}.json`);
			const prior: Screened | undefined = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
			const row = prior ?? (await screen(source));
			if (!prior) writeFileSync(file, JSON.stringify(row), { flag: "wx" });
			outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + 1;
			if (++done % 50 === 0) console.log(done, queue.length, outcomes);
			if (
				done >= 10 &&
				Object.entries(outcomes).every(([k]) => k.includes("unavailable") || k.endsWith("401") || k.endsWith("403"))
			)
				throw new Error("collection_unavailable");
			if (!prior) await delay(550);
		}
	}
	await Promise.all(Array.from({ length: 6 }, worker));
	console.log({ pool: pool.length, queried: queue.length, outcomes });
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["--collect-public"]);
	checkHost();
	assert(!existsSync(join(root, "inputs.json")));
	const pool = candidates();
	await collect(pool.slice(0, Math.min(pool.length, 1000)));
}
