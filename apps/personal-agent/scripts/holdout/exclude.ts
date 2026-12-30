// Freeze the full pre-200 sampling frame, including screened-out, queued and synthetic sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const app = join(import.meta.dirname, "../..");
const output = join(app, "experiments/flash-200/history.json");
const digest = "f9c86f628d4396f72a2a28b03df7919f3095dbdfad9227a5897e06b02bcd09bc";
type Release = { repository: string; releaseId: number; rawBody: string | null; tagName: string };
type Input = { packageName: string; release: Release };

function sha(text: string) {
	return createHash("sha256").update(text).digest("hex");
}

/** Identify repeated text even if release headings, versions, links, credits or bullets differ. */
export function normalizedBodySha256(body: string) {
	const prose = body
		.normalize("NFKC")
		.toLowerCase()
		.replace(/^#{1,6}[ \t]+.*$/gm, "");
	const core = prose
		.replace(/\[([^\]\r\n]*)\]\(https?:\/\/[^)\r\n]*\)/g, "$1")
		.replace(/https?:\/\/\S+|(?:by\s+)?@[\w-]+|\b[a-f0-9]{7,40}\b|\bv?\d+(?:\.\d+)*\b/g, " ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
	return sha(core);
}

/** Rebuild from the original public metadata downloads. No labels or forecasts are loaded. */
export function history() {
	const downloads: {
		hashes: Record<string, string>;
		repositories: string[];
		packages: string[];
		releases: Release[];
	} = JSON.parse(
		execFileSync("python", ["-I", "-S", "-B", join(import.meta.dirname, "catalog.py"), "--public-metadata"], {
			encoding: "utf8",
			maxBuffer: 8_388_608,
			windowsHide: true,
		}),
	);
	const sources: Record<string, string> = {};
	function read(file: string) {
		const text = readFileSync(join(app, file), "utf8");
		sources[file] = sha(text);
		return text;
	}
	const dev: { holdout: { excludedRepositories: string[]; status: string } } = JSON.parse(
		read("experiments/week-9-10/sources.json"),
	);
	assert.equal(dev.holdout.status, "not_run");
	const repos = new Set<string>();
	const names = new Set<string>([...downloads.packages, "execa", "ky", "p-map", "next", "react-redux", "vue", "got"]);
	for (const repo of [
		...dev.holdout.excludedRepositories,
		...downloads.repositories,
		"earendil-works/pi",
		"badlogic/pi-mono",
	])
		repos.add(repo.toLowerCase().replace(/\/$/, ""));
	const snapshot: { releases: Release[] } = JSON.parse(read("experiments/releases/snapshot.json"));
	const releases: Release[] = [...downloads.releases, ...snapshot.releases];
	function add({ packageName, release }: Input) {
		names.add(packageName.toLowerCase());
		releases.push(release);
	}
	for (const key of ["docs", "legacy-2", "pr", "symbol-passive", "symbol", "yaml-291"])
		add(JSON.parse(read(`fixtures/releases/${key}.json`)));
	function addBatch(file: string) {
		const rows: Input[] = JSON.parse(read(file));
		for (const row of rows) add(row);
	}
	addBatch("experiments/week-9-10/releases.json");
	for (const batch of ["final", "review", "validation", "grounded", "lines"]) {
		const dir = `experiments/flash-${batch}`;
		for (const arm of ["synthetic-input", "public"]) addBatch(`${dir}/${arm}/inputs.json`);
		// Candidate queues, alternate names and canonical GitHub links in acquisition notes.
		const notes = read(`${dir}/public/sources.md`);
		for (const m of notes.matchAll(
			/(?:https?:\/\/(?:api\.)?github\.com\/(?:repos\/)?|(?<![.\w@%/-]))([a-z][a-z\d-]*\/[a-z_-][a-z\d._-]*)(?![\w.-])/gi,
		)) {
			const repo = m[1].toLowerCase();
			if (repo === "and/or" || repo.startsWith("packages/") || repo === "zustand/context") continue;
			repos.add(repo);
		}
	}
	const releaseIds = new Set<number>();
	const rawBodies = new Set<string>();
	const templates = new Set<string>();
	for (const { repository, releaseId, rawBody, tagName } of releases) {
		repos.add(repository.toLowerCase());
		releaseIds.add(releaseId);
		const tagged = /^((?:@[\w.-]+\/)?[\w.-]+)@v?\d+\./.exec(tagName);
		if (tagged) names.add(tagged[1].toLowerCase());
		if (!rawBody?.trim()) continue;
		rawBodies.add(sha(rawBody));
		templates.add(normalizedBodySha256(rawBody));
	}
	return {
		repositories: [...repos].sort(),
		packages: [...names].sort(),
		releaseIds: [...releaseIds].sort((a, b) => a - b),
		rawBodySha256: [...rawBodies].sort(),
		normalizedBodySha256: [...templates].sort(),
		sources,
		downloads: downloads.hashes,
	};
}

/** Require the sealed exclusion file and its checked-in inputs, without private files or downloads. */
export function verifyHistory() {
	const text = readFileSync(output, "utf8");
	assert.equal(sha(text), digest, "Exclusion file changed");
	const data: ReturnType<typeof history> = JSON.parse(text);
	for (const [file, expected] of Object.entries(data.sources))
		assert.equal(sha(readFileSync(join(app, file), "utf8")), expected, file);
	return data;
}

if (import.meta.main) {
	assert.equal(process.argv.length, 3);
	const mode = process.argv[2];
	if (mode === "--seal") {
		const text = `${JSON.stringify(history(), null, 2)}\n`;
		mkdirSync(join(app, "experiments/flash-200"), { recursive: true });
		writeFileSync(output, text, { flag: "wx", flush: true });
		console.log(sha(text));
	} else {
		assert(mode === "--audit" || mode === "--verify");
		const data = verifyHistory();
		if (mode === "--audit") assert.deepEqual(history(), data);
		console.log(data.repositories.length, data.packages.length, data.releaseIds.length);
	}
}
