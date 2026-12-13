// Offline fixture boundary. Only raw inputs from loadInput may be passed to a future analysis tool.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	arr,
	compile,
	int,
	lit,
	map,
	obj,
	oneOf,
	type Static,
	str,
	union,
	type Validator,
} from "@earendil-works/pi-schema";
import { changeSchema } from "./extraction.ts";
import { releaseFields } from "./releases.ts";

const text = str({ pattern: "\\S" });
const ref = str({ pattern: "^[a-z0-9][a-z0-9-]*$" });
const file = str({ pattern: "^(?:[\\w-]+/)*[\\w-]+\\.ts$" });
const line = int({ minimum: 1 });
const sourceType = oneOf(["synthetic", "real"]);
const repository = str({ pattern: "^[\\w.-]+/[\\w.-]+$" });
const sha = str({ pattern: "^[a-f0-9]{40}$" });
const named = obj({ kind: lit("named"), file, line, importPath: text, exportName: text, localName: text });
const changes = arr(changeSchema, { minItems: 1 });
const negative = { location: named, changes, impactLevel: lit("none"), notification: lit("skip") };
const expected = union([
	obj({
		kind: lit("affected"),
		location: named,
		changes,
		impactLevel: lit("high"),
		notification: oneOf(["send", "skip"]),
	}),
	obj({ kind: lit("not_found"), ...negative }),
	obj({ kind: lit("excluded"), ...negative }),
	obj({
		kind: lit("uncertain"),
		impactLevel: lit("unknown"),
		notification: lit("review"),
		changes,
		location: union([named, obj({ kind: lit("reexport"), file, line, snippet: text })]),
		reason: oneOf([
			"missing_change",
			"missing_import_path",
			"missing_export_name",
			"ambiguous_scope",
			"incomplete_scan",
		]),
	}),
]);

const version = { schemaVersion: lit(1), datasetVersion: text };
const evalCase = obj({
	...version,
	caseId: str({ pattern: "^[A-Z][0-9]{2,}$" }),
	scenario: text,
	sourceType,
	groupId: repository,
	split: oneOf(["dev", "holdout"]),
	packageName: text,
	installedVersion: text,
	targetVersion: text,
	projectSnapshotRef: ref,
	releaseSnapshotRefs: arr(ref, { minItems: 1, uniqueItems: true }),
	rule: oneOf(["high-breaking-removal-v1", "high-breaking-v1"]),
	expectedOutcome: expected,
	annotationReason: text,
	annotationStatus: oneOf(["specified", "pending", "confirmed"]),
});
const manifest = obj({
	...version,
	annotationSpec: lit("0.2"),
	holdoutPlan: obj({ real: lit(3), synthetic: lit(1) }),
	cases: arr(evalCase, { minItems: 1 }),
});
export type EvalCase = Static<typeof evalCase>;
export type DatasetManifest = Static<typeof manifest>;
export const manifestValidator = compile(manifest);

const projectFiles = { sourceFile: file, lockfile: lit("package-lock.json") };
export const projectValidator = compile(
	union([
		obj({ sourceType: lit("synthetic"), ...projectFiles }),
		obj({
			sourceType: lit("real"),
			...projectFiles,
			repository,
			commit: sha,
			collectedAt: text,
			scope: lit("excerpt"),
			lockBlob: sha,
			sourceBlob: sha,
			lockLine: line,
		}),
	]),
);
export const releaseValidator = compile(
	obj({ sourceType, packageName: text, release: obj({ ...releaseFields, repository, releaseUrl: text }) }),
);
export const lockValidator = compile(
	obj({ lockfileVersion: lit(3), packages: map(obj({ version: text }, { open: true })) }, { open: true }),
);
const packageValidator = compile(obj({ sourceType: lit("synthetic"), dependencies: map(text) }, { open: true }));

export const fixtures = join(import.meta.dirname, "../fixtures");
export const manifestPath = join(import.meta.dirname, "../dataset/manifest.json");

function read<T>(path: string, validator: Validator<T>): T {
	const result = validator.validate(JSON.parse(readFileSync(path, "utf8")));
	if (!result.ok) throw new Error(`${path}: ${result.errors[0].path} ${result.errors[0].message}`);
	return result.value;
}

// Select fields explicitly. Never spread the manifest row or load a holdout into the development process.
export function loadInput(row: EvalCase, root = fixtures) {
	if (row.split !== "dev") throw new Error("Sealed split");
	const { packageName, installedVersion, targetVersion, rule } = row;
	const dir = join(root, "projects", row.projectSnapshotRef);
	const project = read(join(dir, "snapshot.json"), projectValidator);
	const lock = read(join(dir, project.lockfile), lockValidator);
	const locked = lock.packages[`node_modules/${packageName}`];
	if (row.sourceType !== project.sourceType || locked?.version !== installedVersion)
		throw new Error("Project source or locked version mismatch");
	if (project.sourceType === "synthetic") {
		const pkg = read(join(dir, "package.json"), packageValidator);
		if (pkg.dependencies[packageName] !== installedVersion) throw new Error("Fixture package mismatch");
	} else if (!Number.isFinite(Date.parse(project.collectedAt))) throw new Error("Invalid project timestamp");
	const source = readFileSync(join(dir, project.sourceFile), "utf8");
	const releases = row.releaseSnapshotRefs.map((id) => {
		const snapshot = read(join(root, "releases", `${id}.json`), releaseValidator);
		const { release } = snapshot;
		const host = row.sourceType === "real" ? "https://github.com" : "https://example.invalid";
		if (
			snapshot.sourceType !== row.sourceType ||
			snapshot.packageName !== packageName ||
			release.repository !== row.groupId ||
			release.repository.startsWith("synthetic/") !== (row.sourceType === "synthetic") ||
			release.releaseUrl !== `${host}/${release.repository}/releases/tag/${release.tagName}` ||
			!Number.isFinite(Date.parse(release.publishedAt)) ||
			!Number.isFinite(Date.parse(release.collectedAt))
		)
			throw new Error("Release provenance mismatch");
		return release;
	});
	return { packageName, installedVersion, targetVersion, rule, project, source, lock, releases };
}
