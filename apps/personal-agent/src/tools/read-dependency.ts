// Resolve one direct npm dependency from a pinned manifest and package-lock v2/v3.
import { bool, compile, lit, map, nullable, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-schema";
import semver from "semver";
import { type ProjectSnapshot, readProject } from "./project.ts";
import {
	checkAccess,
	digest,
	failureSchema,
	packageNameSchema,
	snapshotFailure,
	stable,
	stableVersion,
	type ToolContext,
} from "./protocol.ts";

export const dependencyParams = obj({ packageName: packageNameSchema });
const args = compile(dependencyParams);
const success = obj({
	kind: lit("ok"),
	packageName: packageNameSchema,
	installedVersion: stableVersion,
	dependencyType: nullable(oneOf(["dependencies", "devDependencies"])),
	declaredVersion: nullable(str()),
	projectSnapshotRef: digest,
	sourceType: oneOf(["synthetic", "real"]),
	evidence: obj({
		manifestPath: nullable(lit("package.json")),
		lockfilePath: lit("package-lock.json"),
		lockfileVersion: oneOf([2, 3]),
		packageEntry: str(),
		collectedAt: str(),
		coverage: oneOf(["direct", "lock_excerpt"]),
	}),
});
export const dependencyOutput = union([success, failureSchema]);
export type Dependency = Static<typeof success>;

const declarations = {
	dependencies: opt(map(str())),
	devDependencies: opt(map(str())),
	peerDependencies: opt(map(str())),
	optionalDependencies: opt(map(str())),
};
const manifest = compile(obj(declarations, { open: true }));
const lock = compile(
	obj(
		{
			lockfileVersion: oneOf([2, 3]),
			packages: map(
				obj({ version: opt(str()), name: opt(str()), link: opt(bool()), resolved: opt(str()) }, { open: true }),
			),
		},
		{ open: true },
	),
);

export function readDependency(raw: unknown, ctx: ToolContext): Static<typeof dependencyOutput> {
	const deadline = performance.now() + (ctx.timeoutMs ?? 10000);
	if (!args.check(raw)) return { kind: "invalid_input", reason: "invalid_parameters" };
	const denied = checkAccess(ctx, raw.packageName, "read_dependency");
	if (denied) return denied;
	if (performance.now() >= deadline) return { kind: "unavailable", reason: "timeout" };
	try {
		const result = resolveDependency(
			raw.packageName,
			ctx.input.projectSnapshotRef,
			readProject(ctx.directory, ctx.input),
		);
		if (performance.now() >= deadline) return { kind: "unavailable", reason: "timeout" };
		return result;
	} catch (error) {
		return snapshotFailure(error);
	}
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function resolveDependency(
	packageName: string,
	projectSnapshotRef: string,
	project: ProjectSnapshot,
): Static<typeof dependencyOutput> {
	const { sourceType } = project;
	let dependencyType: Dependency["dependencyType"] = null;
	let declaredVersion: string | null = null;
	if (project.manifest === undefined) {
		if (!project.metadata || sourceType !== "real" || !project.gaps.includes("excerpt"))
			return { kind: "unavailable", reason: "manifest_missing" };
	} else {
		const pkg = parse(project.manifest);
		if (!manifest.check(pkg)) return { kind: "unavailable", reason: "invalid_manifest" };
		if (pkg.optionalDependencies && Object.hasOwn(pkg.optionalDependencies, packageName))
			return { kind: "unavailable", reason: "optional_dependency" };
		for (const key of ["dependencies", "devDependencies"] as const) {
			const section = pkg[key];
			if (!section || !Object.hasOwn(section, packageName)) continue;
			if (dependencyType) return { kind: "unavailable", reason: "ambiguous_declaration" };
			dependencyType = key;
			declaredVersion = section[packageName];
		}
		if (declaredVersion === null) {
			if (pkg.peerDependencies && Object.hasOwn(pkg.peerDependencies, packageName))
				return { kind: "unavailable", reason: "peer_dependency" };
			return { kind: "not_found", reason: "dependency_not_declared" };
		}
		if (!declaredVersion.trim() || declaredVersion.length > 256 || !semver.validRange(declaredVersion))
			return { kind: "unavailable", reason: "unsupported_declaration" };
	}
	if (project.lock === undefined) return { kind: "unavailable", reason: "lockfile_missing" };
	const data = parse(project.lock);
	if (!lock.check(data)) return { kind: "unavailable", reason: "invalid_lockfile" };
	const packageEntry = `node_modules/${packageName}`;
	const entry = data.packages[packageEntry];
	if (!entry) {
		const nested = Object.keys(data.packages).some((path) => path.endsWith(`/${packageEntry}`));
		return { kind: "unavailable", reason: nested ? "nested_only" : "lock_entry_missing" };
	}
	if (
		entry.link ||
		(entry.name !== undefined && entry.name !== packageName) ||
		(entry.resolved && !/^https?:\/\//.test(entry.resolved))
	)
		return { kind: "unavailable", reason: "unsupported_resolution" };
	const installedVersion = entry.version;
	if (!stable.check(installedVersion) || !semver.valid(installedVersion))
		return { kind: "unavailable", reason: "invalid_locked_version" };
	if (declaredVersion !== null && !semver.satisfies(installedVersion, declaredVersion))
		return { kind: "unavailable", reason: "manifest_lock_mismatch" };
	return {
		kind: "ok",
		packageName,
		installedVersion,
		dependencyType,
		declaredVersion,
		projectSnapshotRef,
		sourceType,
		evidence: {
			manifestPath: dependencyType ? "package.json" : null,
			lockfilePath: "package-lock.json",
			lockfileVersion: data.lockfileVersion,
			packageEntry,
			collectedAt: new Date().toISOString(),
			coverage: dependencyType ? "direct" : "lock_excerpt",
		},
	};
}
