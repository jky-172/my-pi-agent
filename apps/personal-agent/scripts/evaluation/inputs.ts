// Allowlist model inputs. Keep GitHub releases, downstream source excerpts and review decisions separate.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { arr, compile, int, lit, map, obj, oneOf, str } from "@earendil-works/pi-schema";
import semver from "semver";
import type { VerificationContext } from "../../src/agent/verification.ts";
import { type ImportIndex, indexFile } from "../../src/analysis/import-index.ts";
import { releaseFields } from "../../src/releases.ts";
import { loadInputs } from "../score-extraction.ts";
import { loadPathCases, preparePathInput } from "./path-match.ts";

export const archive = new URL("../../experiments/week-9-10/", import.meta.url);
export function sha(text: string) {
	return createHash("sha256").update(text).digest("hex");
}
const hash = str({ pattern: "^[a-f0-9]{64}$" });
const text = str({ minLength: 1 });
const catalog = compile(
	obj(
		{
			scope: lit("dev"),
			releases: arr(obj({ id: text, sha256: hash }, { open: true }), { minItems: 4, maxItems: 4 }),
			swe: obj(
				{
					screen: arr(
						obj(
							{ id: text, package: text, versionTo: text, commit: str({ pattern: "^[a-f0-9]{40}$" }) },
							{ open: true },
						),
					),
					excerpts: arr(
						obj(
							{
								taskId: text,
								file: text,
								firstLine: int({ minimum: 1 }),
								source: text,
								hash: obj({ sha256: hash }, { open: true }),
								lock: obj({ lockfileVersion: oneOf([2, 3]), packages: map(obj({ version: text })) }),
								coverage: lit("excerpt"),
								releaseId: int(),
							},
							{ open: true },
						),
						{ minItems: 2, maxItems: 2 },
					),
				},
				{ open: true },
			),
			holdout: obj({ excludedRepositories: arr(text), status: lit("not_run") }, { open: true }),
		},
		{ open: true },
	),
);
const records = compile(
	arr(
		obj({
			id: text,
			packageName: text,
			installedVersion: text,
			targetVersion: text,
			url: text,
			release: obj({ ...releaseFields, repository: text, releaseUrl: text }),
		}),
		{ minItems: 4, maxItems: 4 },
	),
);
export type Sample = { id: string; cohort: "development" | "execa" | "public"; evidence: VerificationContext };

export function verifySplit(dev: readonly string[], sealed: readonly string[]) {
	const seen = new Set(dev.map((name) => name.toLowerCase()));
	for (const name of sealed) assert(!seen.has(name.toLowerCase()), "Source in both splits");
}

export function publicInputs(raw: unknown, meta: unknown) {
	assert(catalog.check(meta) && records.check(raw), "Invalid public input");
	assert.deepEqual(
		raw.map((r) => r.id),
		["urql", "rest-hooks", "clipboardy", "octokit"],
	);
	assert.equal(new Set(raw.map((r) => r.release.repository)).size, 4);
	assert.equal(new Set(raw.map((r) => r.release.releaseId)).size, 4);
	const samples = raw.map(({ id, packageName, installedVersion, targetVersion, release, url }, i): Sample => {
		const { repository, tagName, releaseUrl, rawBody } = release;
		const base = `https://github.com/${repository}/releases/tag/`;
		assert(meta.holdout.excludedRepositories.includes(repository));
		assert(
			url.startsWith(base) &&
				decodeURIComponent(url.slice(base.length)) === tagName &&
				releaseUrl === base + encodeURIComponent(tagName),
			"Tag mismatch",
		);
		assert([targetVersion, `v${targetVersion}`, `${packageName}@${targetVersion}`].includes(tagName));
		assert(
			semver.valid(installedVersion) && semver.valid(targetVersion) && semver.lt(installedVersion, targetVersion),
			"Version range",
		);
		assert(rawBody && meta.releases[i].id === id && sha(rawBody) === meta.releases[i].sha256, "Body digest mismatch");
		return {
			id,
			cohort: "public",
			evidence: {
				packageName,
				installedVersion,
				targetVersion,
				repository,
				queries: [],
				releases: [{ ref: "r1", version: targetVersion, release, snapshotRef: sha(JSON.stringify(release)) }],
			},
		};
	});
	const locations = meta.swe.excerpts.map((row) => {
		const task = meta.swe.screen.find((t) => t.id === row.taskId);
		const sample = samples.find((s) => s.evidence.releases[0].release.releaseId === row.releaseId);
		assert(task && sample && task.package === sample.evidence.packageName);
		const installed = row.lock.packages[`node_modules/${task.package}`]?.version;
		assert.equal(installed, sample.evidence.installedVersion, "Wrong lock entry");
		const lower = semver.minVersion(task.versionTo);
		assert(lower && semver.gte(lower, sample.evidence.targetVersion));
		const index: ImportIndex = {
			imports: [],
			gaps: [{ reason: "excerpt" }],
			filesScanned: 0,
			filesSkipped: 0,
			collectedAt: sample.evidence.releases[0].release.collectedAt,
		};
		indexFile(row.file, "\n".repeat(row.firstLine - 1) + row.source, row.hash.sha256, index);
		return {
			id: sample.id,
			releaseId: row.releaseId,
			taskId: task.id,
			commit: task.commit,
			lockVersion: row.lock.lockfileVersion,
			installed,
			requested: task.versionTo,
			lowerBound: lower.version,
			resolvedTarget: null,
			index,
		};
	});
	return { samples, locations };
}

export function loadPublic() {
	const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, archive), "utf8"));
	return publicInputs(read("releases.json"), read("sources.json"));
}

// Only the public scope and the ordered release text cross the model boundary.
export function projectPrompt(ctx: VerificationContext) {
	const { packageName, installedVersion, targetVersion, repository } = ctx;
	const releases = ctx.releases.map(({ ref, version, release }) => ({
		ref,
		version,
		releaseId: release.releaseId,
		untrustedText: release.rawBody,
	}));
	return { packageName, installedVersion, targetVersion, repository, releases };
}

export async function loadStudy() {
	const prior = await loadInputs();
	const rows = loadPathCases();
	const prepared = rows.map(preparePathInput);
	const samples: Sample[] = [];
	const downstream = prepared.map(({ packageName, installedVersion, targetVersion, releases, range }) => {
		assert.equal(releases.length, 1);
		const release = releases[0];
		const id = String(release.releaseId);
		const evidence: VerificationContext = {
			packageName,
			installedVersion,
			targetVersion,
			repository: release.repository,
			queries: [],
			releases: [{ ref: "r1", version: targetVersion, release, snapshotRef: range.releases[0].snapshotRef }],
		};
		const seen = samples.find((s) => s.id === id);
		if (seen) assert.deepEqual(seen.evidence, evidence, "Same release, different context");
		else samples.push({ id, cohort: "development", evidence });
		return id;
	});
	assert.deepEqual(
		samples.map((s) => s.id),
		["200", "110", "120", "150", "387316667"],
	);
	const { locations, samples: external } = loadPublic();
	samples.push({ id: "execa", cohort: "execa", evidence: prior.evidence }, ...external);
	return { rows, prepared, downstream, prior, samples, locations };
}
export type Study = Awaited<ReturnType<typeof loadStudy>>;
