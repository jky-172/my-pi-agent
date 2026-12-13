// Anonymous public requests only. A failed page invalidates the whole selection.
import { mkdir, writeFile } from "node:fs/promises";
import { arr, bool, compile, int, nullable, obj, str } from "@earendil-works/pi-schema";
import { cutoff, experiment, type Release, repository, sampleSize } from "../src/releases.ts";

const pageSchema = compile(
	arr(
		obj(
			{
				id: int({ minimum: 1 }),
				tag_name: str({ minLength: 1 }),
				html_url: str(),
				draft: bool(),
				prerelease: bool(),
				published_at: nullable(str()),
				body: nullable(str()),
			},
			{ open: true },
		),
	),
);

export async function collect(request: typeof fetch) {
	const selected = new Map<number, Release>();
	const collectedAt = new Date().toISOString();
	let pages = 0;
	for (;;) {
		const page = pages + 1;
		const response = await request(`https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`, {
			headers: {
				Accept: "application/vnd.github+json",
				"X-GitHub-Api-Version": "2026-03-10",
				"User-Agent": "personal-agent-release-study",
			},
			signal: AbortSignal.timeout(30000),
			redirect: "error",
		}).catch(() => {
			throw new Error(`Network failure on page ${page}`);
		});
		if (!response.ok) throw new Error(`HTTP ${response.status} on page ${page}`);
		const parsed = pageSchema.validate(await response.json().catch(() => null));
		if (!parsed.ok) throw new Error(`Invalid GitHub response on page ${page}`);
		for (const item of parsed.value) {
			if (item.draft || item.prerelease || item.published_at === null) continue;
			const date = Date.parse(item.published_at);
			if (!Number.isFinite(date)) throw new Error(`Invalid timestamp on page ${page}`);
			if (date >= Date.parse(cutoff)) continue;
			selected.set(item.id, {
				repository,
				releaseId: item.id,
				tagName: item.tag_name,
				publishedAt: item.published_at,
				releaseUrl: item.html_url,
				rawBody: item.body,
				collectedAt,
			});
		}
		pages++;
		// Follow the pagination relation without accepting a different origin from the header.
		if (!response.headers.get("link")?.includes('rel="next"')) break;
	}
	const releases = [...selected.values()]
		.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || b.releaseId - a.releaseId)
		.slice(0, sampleSize);
	return { cutoff, collectedAt, pages, releases };
}

if (import.meta.main) {
	await mkdir(experiment, { recursive: true });
	try {
		const snapshot = await collect(fetch);
		const file = process.argv[2] ?? new URL("snapshot.json", experiment);
		await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: "wx" });
		console.log({
			pages: snapshot.pages,
			count: snapshot.releases.length,
			empty: snapshot.releases.filter((r) => !r.rawBody?.trim()).length,
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : "Unknown failure";
		console.error(new Date().toISOString(), repository, "No snapshot saved.", reason);
		process.exitCode = 1;
	}
}
