// Construct the new public sampling frame without reading labels, outputs or any project code.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { verifyHistory } from "../holdout/exclude.ts";
import { hash, type Source } from "../holdout/screen.ts";
import { checkHost, parent, root } from "./host-lock.ts";

type Candidate = Source & { downloads: number; keyword: string };
type Prior = Source & { candidates: { releaseId: number; hash: string }[] };
type Result = {
	objects: { package: { name: string; links: { repository?: string } }; downloads?: { monthly?: number } }[];
};
const keywords =
	"cli typescript browser node react vue server file stream http css json api plugin html utility validation webpack babel eslint test cache express vite parser markdown javascript database ui router tools client framework image log date strings".split(
		" ",
	);
const frame = join(root, "frame.json");

export function prior() {
	const h = verifyHistory();
	const rows: Prior[] = JSON.parse(readFileSync(join(parent, "screening.json"), "utf8")).screening;
	const repositories = new Set([...h.repositories, ...rows.map((r) => r.repository.toLowerCase())]);
	const packages = new Set([...h.packages, ...rows.map((r) => r.packageName.toLowerCase())]);
	const owners = new Set([...repositories].map((r) => r.split("/")[0]));
	const ids = new Set([...h.releaseIds, ...rows.flatMap((r) => r.candidates.map((c) => c.releaseId))]);
	const bodies = new Set([...h.rawBodySha256, ...rows.flatMap((r) => r.candidates.map((c) => c.hash))]);
	return { h, repositories, packages, owners, ids, bodies };
}

export function rank(source: Source) {
	return hash(`flash-c8-200/v1/${source.repository.toLowerCase()}`);
}

export function candidates() {
	const candidates: Candidate[] = JSON.parse(readFileSync(frame, "utf8")).candidates;
	return candidates;
}

async function search(keyword: string): Promise<Result> {
	const url = `https://registry.npmjs.org/-/v1/search?text=keywords%3A${keyword}&size=250`;
	for (let i = 0; i < 3; i++) {
		const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30000) });
		if (response.ok) return (await response.json()) as Result;
		await response.body?.cancel();
		if (response.status !== 429) throw new Error(`http_${response.status}`);
		await delay(5000 * (i + 1));
	}
	throw new Error("rate_limit");
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["--discover"]);
	const host = checkHost();
	assert(!existsSync(frame));
	const history = prior();
	const byOwner = new Map<string, Candidate>();
	const summary: Record<string, number> = {};
	for (const keyword of keywords) {
		try {
			const page = await search(keyword);
			summary[keyword] = page.objects.length;
			for (const item of page.objects) {
				const { name, links } = item.package;
				const repository = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(links.repository ?? "")?.[1];
				const downloads = item.downloads?.monthly ?? 0;
				if (
					!repository ||
					repository.includes("..") ||
					!Number.isSafeInteger(downloads) ||
					downloads <= 0 ||
					!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) ||
					name.includes("..") ||
					history.packages.has(name.toLowerCase())
				)
					continue;
				const owner = repository.toLowerCase().split("/")[0];
				if (history.owners.has(owner) || (byOwner.get(owner)?.downloads ?? 0) >= downloads) continue;
				byOwner.set(owner, { repository, packageName: name, downloads, keyword });
			}
		} catch {
			summary[keyword] = -1;
		}
		console.log(keyword, summary[keyword], byOwner.size);
		if (byOwner.size === 0 && Object.keys(summary).length >= 3) throw new Error("registry_unavailable");
		await delay(600);
	}
	const selected = Array.from(byOwner.values()).sort((a, b) => rank(a).localeCompare(rank(b)));
	assert(selected.length >= 400);
	writeFileSync(
		frame,
		`${JSON.stringify({ host, at: new Date().toISOString(), summary, candidates: selected }, null, 2)}\n`,
		{ flag: "wx", flush: true },
	);
}
