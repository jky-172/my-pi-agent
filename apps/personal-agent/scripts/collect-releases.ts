// Anonymous public requests only. A failed page invalidates the whole selection.
import { mkdir, writeFile } from "node:fs/promises";
import { githubReleases } from "../src/connectors/github-releases.ts";
import { cutoff, experiment, type Release, repository, sampleSize } from "../src/releases.ts";

export async function collect(request: typeof fetch) {
	const collectedAt = new Date().toISOString();
	const result = await githubReleases(repository, { request, maxPages: 60, timeoutMs: 30000, authorize: () => true });
	if (result.reason) {
		const page = result.pagesFetched + 1;
		if (result.statusCode) throw new Error(`HTTP ${result.statusCode} on page ${page}`);
		if (result.reason === "invalid_response") throw new Error(`Invalid GitHub response on page ${page}`);
		if (result.reason === "page_limit") throw new Error("GitHub page limit reached");
		throw new Error(`Network failure on page ${page}`);
	}
	const selected: Release[] = [];
	for (const item of result.items) {
		if (
			item.draft ||
			item.prerelease ||
			item.published_at === null ||
			Date.parse(item.published_at) >= Date.parse(cutoff)
		)
			continue;
		selected.push({
			repository,
			releaseId: item.id,
			tagName: item.tag_name,
			publishedAt: item.published_at,
			releaseUrl: item.html_url,
			rawBody: item.body,
			collectedAt,
		});
	}
	const releases = selected
		.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || b.releaseId - a.releaseId)
		.slice(0, sampleSize);
	return { cutoff, collectedAt, pages: result.pagesFetched, releases };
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
