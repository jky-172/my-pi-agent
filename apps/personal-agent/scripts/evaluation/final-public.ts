// Freeze new upstream texts and independent reviews before sending the existing single-release prompt.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { arr, compile, obj, str } from "@earendil-works/pi-schema";
import semver from "semver";
import { numberedRelease, resolveLines } from "../../src/agent/line-evidence.ts";
import { flashModel } from "../../src/agent/model.ts";
import type { VerificationVersion } from "../../src/agent/verification.ts";
import { releaseFields } from "../../src/releases.ts";
import { classification, effects, type Review, rawClaim, ruleClaim, scoreClaims } from "./claims.ts";
import { linePlanFor, planFor, type ResponseRecord, requestExtraction } from "./extract-request.ts";
import { extract, responseRecord } from "./extraction.ts";
import { digestFile, finalArchive } from "./final-freeze.ts";
import { archive, loadStudy, projectPrompt, type Sample, sha, verifySplit } from "./inputs.ts";

const path = join(finalArchive, "public");
const pinned = {
	"sources.md": "47569bc83ee0cc21d454779cbd4896ea6893035cc686cf9a0d858c73e58ef681",
	"inputs.json": "cac46d84a52e674f63678144390338ee51e4485ae5ace23e4e7ebab4849ec270",
	"labels.json": "fae3f1fa1f98adcf7de5a742be89fb32c264ebc8a8709878b7e92d843d2ad7eb",
	"review-b.json": "94d78df29047d72f97b932c45887c6c46506e1831f6e6fa93664d5866208d95f",
	"review-scoped.json": "60c5c31925a0fa6a645b77a6663948fa4dcafcbf71aafd3bcf28c4a53a47bc91",
};
const text = str({ minLength: 1 });
const inputs = compile(
	arr(
		obj({
			id: text,
			packageName: text,
			installedVersion: text,
			targetVersion: text,
			repository: text,
			release: obj({ ...releaseFields, rawBody: text, repository: text, releaseUrl: text }),
		}),
		{ minItems: 8, maxItems: 8 },
	),
);
type Label = Review & { id: string };
const versions = {
	review: { verifier: "clauses-4", comparison: "clauses-3" },
	validation: { verifier: "clauses-5", comparison: "clauses-4" },
	grounded: { verifier: "clauses-6", comparison: "clauses-5" },
	// Keep semantic verification fixed. The previous wire format has its own recorded responses.
	lines: { verifier: "clauses-6", comparison: "clauses-6" },
} as const;
type Batch = keyof typeof versions;

async function prepare() {
	for (const [file, hash] of Object.entries(pinned)) assert.equal(digestFile(join(path, file)), hash, file);
	const samples = await readReleases(path, []);
	const plan = {
		pinned,
		model: flashModel,
		verifier: "clauses-3",
		quote: "host",
		policy: "optimized",
		rows: samples.map(planFor),
		pending: ["P03"],
		sensitivity: ["removal", "behavior", "without-P01-P02"],
	};
	return { samples, plan };
}

// Check synthetic inputs as well as previously reviewed GitHub releases before any new request.
function previousFixtures(batch: Batch) {
	const files = {
		"flash-final": "3f870b4ce21fbf0cccda207215fdf90322bbfa665c9051fcdcdbfaa521e41555",
		"flash-review": "1f32c6cceb1896b0117b3b2b35590d51114adde1d8e2a48657c9a6c7dd601a40",
		...((batch === "grounded" || batch === "lines") && {
			"flash-validation": "d10dfe54b36730f38ddf47866830d21cf22084615ebe210f8e595cc91ff2e59a",
		}),
	};
	return Object.entries(files).flatMap(([name, digest]) => {
		const file = join(finalArchive, "..", name, "synthetic-input", "inputs.json");
		const raw = readFileSync(file, "utf8");
		assert.equal(sha(raw), digest, file);
		const fixtures: { packageName: string; release: { repository: string; releaseId: number; rawBody: string } }[] =
			JSON.parse(raw);
		return fixtures;
	});
}

async function readReleases(source: string, prior: Sample[], batch: Batch = "review") {
	const data: unknown = JSON.parse(readFileSync(join(source, "inputs.json"), "utf8"));
	assert(inputs.check(data), "Public input shape");
	const study = await loadStudy();
	const meta = JSON.parse(readFileSync(new URL("sources.json", archive), "utf8"));
	const repos = data.map((r) => r.repository.toLowerCase());
	const known = [...study.samples, ...prior];
	const fixtures = batch === "review" ? [] : previousFixtures(batch);
	verifySplit(
		[
			...meta.holdout.excludedRepositories,
			...known.map((s) => s.evidence.repository),
			...fixtures.map((f) => f.release.repository),
		],
		repos,
	);
	assert.equal(new Set(repos).size, data.length);
	if (batch !== "review") {
		const packages = data.map((r) => r.packageName.toLowerCase());
		assert.equal(new Set(packages).size, data.length);
		verifySplit([...known.map((s) => s.evidence.packageName), ...fixtures.map((f) => f.packageName)], packages);
	}
	const previous = [
		...known.flatMap((s) => s.evidence.releases.map((r) => r.release)),
		...fixtures.map((f) => f.release),
	];
	const ids = new Set(previous.map((r) => r.releaseId));
	const normalize = (body: string) => body.trim().replace(/\s+/g, " ").toLowerCase();
	const bodies = new Set(previous.map((r) => normalize(r.rawBody ?? "")));
	return data.map(({ id, packageName, installedVersion, targetVersion, repository, release }, i): Sample => {
		const { releaseId, rawBody, tagName, releaseUrl } = release;
		assert.equal(id, `P0${i + 1}`);
		assert.equal(release.repository, repository);
		assert([targetVersion, `v${targetVersion}`].includes(tagName));
		assert.equal(releaseUrl, `https://github.com/${repository}/releases/tag/${encodeURIComponent(tagName)}`);
		assert(semver.lt(installedVersion, targetVersion));
		const normalized = normalize(rawBody);
		assert(normalized && !ids.has(releaseId) && !bodies.has(normalized));
		ids.add(releaseId);
		bodies.add(normalized);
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
}

function reviews(samples: Sample[]) {
	const read = (name: string): Label[] => JSON.parse(readFileSync(join(path, name), "utf8"));
	const first = read("labels.json");
	const second = read("review-scoped.json");
	assert.equal(first.length, samples.length);
	assert.equal(second.length, samples.length);
	const consensus = samples.map(({ id, evidence }, i) => {
		const a = first[i],
			b = second[i];
		assert.equal(a.id, id);
		const { release } = evidence.releases[0];
		for (const t of a.targets) {
			assert.equal(t.releaseId, release.releaseId);
			const line = release.rawBody?.split(/\r?\n/)[t.line - 1];
			assert(line?.slice(0, t.column - 1).match(/^[-*] $/));
		}
		if (id !== "P03") {
			assert.deepEqual(a, b);
			return a;
		}
		// Both reviewers found the same change. Withhold its type until human adjudication.
		assert.equal(a.targets.length, 1);
		const target = a.targets[0];
		assert.equal(target.changeType, "removal");
		assert.deepEqual(b, { ...a, targets: [{ ...target, changeType: "behavior" }] });
		const { releaseId, line, column } = target;
		return { ...a, targets: [], pending: [{ releaseId, line, column }] };
	});
	return { consensus, first, second };
}

function evaluate(s: Sample, r: ResponseRecord, review: Review, version: VerificationVersion = "clauses-3") {
	const observation = extract(s, r, version);
	const b = observation.B?.map(rawClaim) ?? [],
		c = observation.C?.map(ruleClaim) ?? [];
	const A = scoreClaims(s, review, observation.A.map(ruleClaim));
	const B = scoreClaims(s, review, b),
		C = scoreClaims(s, review, c);
	return {
		id: s.id,
		repository: s.evidence.repository,
		status: r.status,
		reason: r.reason,
		planned: review.targets.length,
		pending: review.pending.length,
		observation,
		A,
		B,
		C,
		effect: effects(A, B, C, b, c),
	};
}

function summarize(rows: ReturnType<typeof evaluate>[]) {
	const arms = (["A", "B", "C"] as const).map((arm) => {
		const scores = rows.map((r) => r[arm]);
		const sum = (field: "tp" | "fp" | "fn" | "unscored") => scores.reduce((n, s) => n + s[field], 0);
		const negatives = rows.filter((r) => !r.planned && !r.pending);
		const valid = (r: (typeof rows)[number]) => arm === "A" || r.status === "completed";
		return {
			arm,
			inputs: rows.length,
			valid: rows.filter(valid).length,
			...classification(sum("tp"), sum("fp"), sum("fn")),
			unscored: sum("unscored"),
			negatives: negatives.length,
			validNegatives: negatives.filter(valid).length,
			falseAlarms: negatives.filter((r) => r[arm].fp > 0).length,
		};
	});
	const lost = rows.reduce((n, r) => n + r.effect.lost.length, 0);
	const tp = arms[1].tp;
	return { arms, lost, falseRejectionRate: tp ? lost / tp : null };
}

async function compute(directory: string) {
	const { samples, plan } = await prepare();
	const read = (name: string) => readFileSync(join(directory, name), "utf8");
	assert.deepEqual(JSON.parse(read("plan.json")), plan);
	const records = responses(read("attempts.jsonl"));
	assert.equal(records.length, samples.length);
	const { consensus, first, second } = reviews(samples);
	const score = (labels: Label[]) => samples.map((s, i) => evaluate(s, records[i], labels[i]));
	const rows = score(consensus);
	return {
		rows,
		primary: summarize(rows),
		sensitivity: {
			removal: summarize(score(first)),
			behavior: summarize(score(second)),
			withoutRelated: summarize(rows.slice(2)),
		},
	};
}

function responses(log: string, numbered?: Sample[]) {
	return log
		.trimEnd()
		.split("\n")
		.map((line, i) => {
			const { bodySha256, lines, ...record } = JSON.parse(line);
			assert.match(bodySha256, /^[0-9a-f]{64}$/);
			assert(responseRecord.check(record) && record.status !== "not_run");
			if (numbered && record.status === "completed") {
				const parsed = resolveLines(lines, projectPrompt(numbered[i].evidence).releases);
				assert(parsed.kind === "ok", "invalid_line_response");
				assert.deepEqual(parsed.value, record.candidate, "line_evidence_mismatch");
			} else assert.equal(lines, undefined);
			return record;
		});
}

export async function replayFinalPublic(directory: string) {
	const result = await compute(directory);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "scores.json"), "utf8")), result);
	return result;
}

export async function runFinalPublic(directory: string, key: string, requestForRun: (id: string) => typeof fetch) {
	const { samples, plan } = await prepare();
	await collect(directory, key, requestForRun, samples, plan);
	writeFileSync(join(directory, "scores.json"), `${JSON.stringify(await compute(directory), null, 2)}\n`, {
		flag: "wx",
		flush: true,
	});
	return replayFinalPublic(directory);
}

async function collect(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	samples: Sample[],
	plan: { rows: ReturnType<typeof planFor>[] },
) {
	mkdirSync(directory);
	const write = (name: string, value: unknown) =>
		writeFileSync(join(directory, name), `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", flush: true });
	write("plan.json", plan);
	for (const [i, sample] of samples.entries()) {
		const transport = requestForRun(sample.id);
		const numbered = plan.rows[i].promptVersion === "single-lines-1";
		let bodySha256 = "";
		const request: typeof fetch = (url, init) => {
			assert(!bodySha256 && typeof init?.body === "string");
			const { messages, tools } = JSON.parse(init.body);
			assert.equal(tools, undefined);
			assert.equal(messages.length, 2);
			assert.equal(sha(messages[0].content), plan.rows[i].promptSha256);
			assert.equal(messages[1].role, "user");
			const prompt = projectPrompt(sample.evidence);
			assert.deepEqual(
				JSON.parse(messages[1].content),
				numbered ? { ...prompt, releases: prompt.releases.map(numberedRelease) } : prompt,
			);
			bodySha256 = sha(init.body);
			return transport(url, init);
		};
		// The frozen helper names the host-only evidence pattern check "diagnostic".
		const { lines, ...record } = await requestExtraction(
			sample,
			key,
			request,
			numbered ? "lines" : "diagnostic",
			flashModel,
			"optimized",
		);
		assert(bodySha256 && responseRecord.check(record));
		appendFileSync(join(directory, "attempts.jsonl"), `${JSON.stringify({ ...record, lines, bodySha256 })}\n`, {
			flush: true,
		});
	}
}

// Replay both host versions on exactly the same Flash candidates, including failures.
function paired(samples: Sample[], labels: Label[], directory: string, batch: Batch = "review") {
	const records = responses(
		readFileSync(join(directory, "attempts.jsonl"), "utf8"),
		batch === "lines" ? samples : undefined,
	);
	assert.equal(records.length, samples.length);
	const score = (version: VerificationVersion) => {
		const rows = samples.map((s, i) => evaluate(s, records[i], labels[i], version));
		return { rows, ...summarize(rows) };
	};
	const { comparison, verifier } = versions[batch];
	return { before: score(comparison), after: score(verifier) };
}

export async function publicRegression() {
	const { samples } = await prepare();
	return paired(samples, reviews(samples).consensus, path);
}

function agreement(samples: Sample[], source: string) {
	const read = (name: string): Label[] => JSON.parse(readFileSync(join(source, name), "utf8"));
	const first = read("labels.json");
	const second = read("review-b.json");
	for (const list of [first, second])
		assert.deepEqual(
			list.map((l) => l.id),
			samples.map((s) => s.id),
		);
	const consensus = samples.map(({ id, evidence }, i): Label => {
		const { release } = evidence.releases[0];
		const lines = release.rawBody?.split(/\r?\n/);
		assert(lines);
		const a = first[i],
			b = second[i];
		const marked = new Set<number>();
		for (const label of [a, b]) {
			assert(label.complete && !label.excluded.length);
			for (const t of [...label.targets, ...label.pending]) {
				assert.equal(t.releaseId, release.releaseId);
				const original: string = lines[t.line - 1];
				assert(original?.trim());
				assert.equal(t.column, original.indexOf(original.trimStart().replace(/^(?:[-*+]|\d+\.)\s+/, "")) + 1);
				marked.add(t.line);
			}
		}
		const agreed: Label = { id, complete: true, targets: [], excluded: [], pending: [] };
		for (const line of marked) {
			const left = a.targets.filter((x) => x.line === line),
				right = b.targets.filter((x) => x.line === line);
			const uncertain = [...a.pending, ...b.pending].find((x) => x.line === line);
			if (!uncertain && isDeepStrictEqual(left, right)) agreed.targets.push(...left);
			else
				agreed.pending.push({
					releaseId: release.releaseId,
					line,
					column: (uncertain ?? left[0] ?? right[0]).column,
				});
		}
		return agreed;
	});
	return { consensus, first, second };
}

export async function reviewPublicPlan(source: string) {
	return publicPlan(source, "review");
}

async function publicPlan(source: string, batch: Batch) {
	const prior = await prepare();
	if (batch !== "review") {
		const previous = join(finalArchive, "../flash-review/public");
		assert.equal(
			digestFile(join(previous, "inputs.json")),
			"5257abdc1d01d89ae0348c2d6eb61c326f343a65c077b0c800af06a3f7a5b507",
		);
		prior.samples.push(...(await readReleases(previous, prior.samples)));
	}
	if (batch === "grounded" || batch === "lines") {
		const previous = join(finalArchive, "../flash-validation/public");
		assert.equal(
			digestFile(join(previous, "inputs.json")),
			"4a7fcab277bb0ae5137497ebc201d8d857ffe2ccfbddaf9bab9425b1d18f6d3a",
		);
		prior.samples.push(...(await readReleases(previous, prior.samples, "validation")));
	}
	const samples = await readReleases(source, prior.samples, batch);
	if (batch === "review")
		verifySplit(
			prior.samples.map((s) => s.evidence.packageName),
			samples.map((s) => s.evidence.packageName),
		);
	const files = ["inputs.json", "labels.json", "review-b.json", "sources.md"];
	const data = Object.fromEntries(files.map((f) => [f, digestFile(join(source, f))]));
	const plan = {
		data,
		model: flashModel,
		...versions[batch],
		quote: batch === "lines" ? "lines" : "host",
		policy: "optimized",
		rows: samples.map(batch === "lines" ? linePlanFor : planFor),
		disagreements: "pending-by-line",
	};
	return { samples, plan };
}

async function reviewScores(directory: string, source: string, batch: Batch) {
	const { samples, plan } = await publicPlan(source, batch);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "plan.json"), "utf8")), plan);
	const { consensus, first, second } = agreement(samples, source);
	const primary = paired(samples, consensus, directory, batch);
	const alternative = (labels: Label[]) => summarize(paired(samples, labels, directory, batch).after.rows);
	return { consensus, ...primary, sensitivity: { first: alternative(first), second: alternative(second) } };
}

export async function replayReviewPublic(directory: string, source = directory) {
	return replay(directory, source, "review");
}

/** Score the frozen C4/C5 pair and both independent reviews without calling the model. */
export async function replayValidationPublic(directory: string, source = directory) {
	return replay(directory, source, "validation");
}

/** Recompute C5 and C6 scores from one archived model proposal per release. */
export async function replayGroundedPublic(directory: string, source = directory) {
	return replay(directory, source, "grounded");
}

/** Rematerialize the line references from the frozen releases and check every stored proposal. */
export async function replayLinesPublic(directory: string, source = directory) {
	return replay(directory, source, "lines");
}

async function replay(directory: string, source: string, batch: Batch) {
	const result = await reviewScores(directory, source, batch);
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "scores.json"), "utf8")), result);
	return result;
}

export async function runReviewPublic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	source: string,
) {
	return run(directory, key, requestForRun, source, "review");
}

/** Capture one proposal per fresh release for the C4/C5 comparison. */
export async function runValidationPublic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	source: string,
) {
	return run(directory, key, requestForRun, source, "validation");
}

/** Capture one fresh response per text after all prior cohorts and annotation positions are checked. */
export async function runGroundedPublic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	source: string,
) {
	return run(directory, key, requestForRun, source, "grounded");
}

/** Record one line-based response per release, with the C6 scorer and provisional reviews unchanged. */
export async function runLinesPublic(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	source: string,
) {
	return run(directory, key, requestForRun, source, "lines");
}

async function run(
	directory: string,
	key: string,
	requestForRun: (id: string) => typeof fetch,
	source: string,
	batch: Batch,
) {
	const { samples, plan } = await publicPlan(source, batch);
	agreement(samples, source);
	await collect(directory, key, requestForRun, samples, plan);
	writeFileSync(
		join(directory, "scores.json"),
		`${JSON.stringify(await reviewScores(directory, source, batch), null, 2)}\n`,
		{ flag: "wx", flush: true },
	);
	return replay(directory, source, batch);
}
