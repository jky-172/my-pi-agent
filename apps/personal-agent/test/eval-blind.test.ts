// Entirely fabricated in-memory schema probes. The three "real" slots exercise validation only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { blindPaths } from "../scripts/evaluation/blind.ts";

function fabricated() {
	const cases = [1, 2, 3, 4].map((n) => {
		const synthetic = n === 4;
		const owner = synthetic ? "synthetic" : "constructed-probe";
		const repository = `${owner}/fixture-${n}`;
		const host = synthetic ? "https://example.invalid" : "https://github.com";
		const packageName = `@probe/unit-${n}`;
		const importPath = `${packageName}/old`;
		const rawBody = `Removed read from ${importPath}`;
		return {
			id: `H0${n}`,
			sourceType: synthetic ? "synthetic" : "real",
			packageName,
			installedVersion: "1.0.0",
			targetVersion: "2.0.0",
			rule: "high-breaking-removal-v1",
			project: {
				repository: `${owner}/downstream-${n}`,
				commit: String(n).repeat(40),
				lockSha256: String(n).repeat(64),
				scanGaps: [] as string[],
				files: [
					{
						file: "src/index.ts",
						firstLine: 1,
						source: `import { read as previous } from '${n === 1 ? packageName : importPath}';\nthrow new Error('never run');`,
					},
				],
			},
			release: {
				repository,
				releaseId: n,
				tagName: "v2.0.0",
				releaseUrl: `${host}/${repository}/releases/tag/v2.0.0`,
				rawBody,
				publishedAt: "2001-01-01",
				collectedAt: "2001-01-02",
			},
			changes: [
				{
					releaseId: n,
					changeType: "removal",
					evidenceLevel: "path_verified",
					exportName: "read",
					importPath,
					reason: "explicit_import_path",
					sourceLocation: { line: 1, column: 1 },
					evidenceSnippet: rawBody,
				},
			],
		};
	});
	return { protocol: "blind-paths-1", cases };
}

test("constructed pairs share immutable evidence, preserve gaps and omit raw text", () => {
	const data = fabricated();
	const project = data.cases[2].project;
	project.scanGaps.push("excerpt");
	project.files[0].firstLine = 23;
	const text = JSON.stringify(data);
	const result = blindPaths(text);
	assert.deepEqual(blindPaths(text), result);
	assert.match(result.inputSha256, /^[a-f0-9]{64}$/);
	assert.equal(result.pairs.length, 4);
	const [a, b, c, d] = result.pairs;
	assert.equal(a.V1.impact, "affected");
	assert.equal(a.V2.impact, "not_found");
	assert.equal(b.V2.locations[0].localName, "previous");
	assert.equal(c.V1.impact, "uncertain");
	assert.equal(c.V2.candidates[0].line, 23);
	assert.equal(d.sourceType, "synthetic");
	assert.equal(d.V2.notification, "send");
	assert.doesNotMatch(JSON.stringify(result), /never run|Removed read/);
});

type Probe = ReturnType<typeof fabricated>["cases"][number];
function reject(...mutations: ((a: Probe, b: Probe) => void)[]) {
	for (const mutate of mutations) {
		const data = fabricated();
		mutate(data.cases[0], data.cases[1]);
		assert.throws(() => blindPaths(JSON.stringify(data)));
	}
}

test("constructed invalid batches reject answer fields, source overlap, duplicates and wrong mix", () => {
	const data = fabricated();
	assert.throws(() => blindPaths(JSON.stringify({ ...data, cases: data.cases.slice(1) })));
	assert.throws(() => blindPaths(JSON.stringify({ ...data, cases: [...data.cases, data.cases[0]] })));
	assert.throws(() => blindPaths(JSON.stringify({ ...data, answerKey: [] })));
	reject(
		(a) => Object.assign(a, { expectedOutcome: "affected" }),
		(a) => Object.assign(a.project.files[0], { annotationReason: "label" }),
		(a) => Object.assign(a.changes[0], { location: "answer" }),
		(a) => {
			a.sourceType = "synthetic";
		},
		(a) => {
			a.release.repository = "EEMELI/YAML";
		},
		(a) => {
			a.project.repository = "earendil-works/pi";
		},
		(a) => {
			a.project.repository = "joincolony/colonySDK";
		},
		(a, b) => {
			a.id = b.id;
		},
		(a, b) => {
			a.project.repository = b.release.repository;
		},
		(a, b) => {
			a.project.commit = b.project.commit;
		},
		(a, b) => {
			a.release.releaseId = b.release.releaseId;
		},
		(a, b) => {
			a.release.rawBody = b.release.rawBody;
		},
		(a) => {
			a.project.files.push(a.project.files[0]);
		},
	);
});

test("constructed inputs reject unrelated release evidence, wrong versions and invalid scan scope", () => {
	reject(
		(a) => {
			a.targetVersion = a.installedVersion;
		},
		(a) => {
			a.release.tagName = "v1.5.0";
		},
		(a) => {
			a.release.releaseUrl = "https://example.invalid/";
		},
		(a) => {
			a.changes[0].releaseId = 99;
		},
		(a) => {
			a.changes[0].sourceLocation.column = 2;
		},
		(a) => {
			a.changes[0].importPath = "wrong-package";
		},
		(a) => {
			a.project.files[0].file = "../bad.ts";
		},
		(a) => {
			a.project.files[0].firstLine = 7;
		},
	);
});
