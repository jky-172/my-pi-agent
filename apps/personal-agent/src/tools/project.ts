// Capture a host-authorized project once. Tools only inspect the resulting content-addressed snapshot.
import { isUtf8 } from "node:buffer";
import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { arr, compile, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { load } from "../analysis/store.ts";
import { projectValidator } from "../dataset.ts";
import { AnalysisError } from "./protocol.ts";

const schema = obj({
	projectId: str({ minLength: 1 }),
	sourceType: oneOf(["real", "synthetic"]),
	metadata: opt(str()),
	manifest: opt(str()),
	lock: opt(str()),
	files: arr(obj({ file: str(), source: str() })),
	gaps: arr(
		oneOf([
			"excerpt",
			"entry_limit",
			"nested_package",
			"file_size_limit",
			"byte_limit",
			"file_limit",
			"tsconfig_alias",
		]),
	),
	filesSkipped: int({ minimum: 0 }),
});
const validator = compile(schema);
export type ProjectSnapshot = Static<typeof schema>;

type Limits = {
	signal?: AbortSignal;
	maxFiles?: number;
	maxFileBytes?: number;
	maxBytes?: number;
	timeoutMs?: number;
	metadata?: string;
};

const excluded = new Set([".git", "node_modules", "dist", "build", "coverage", "out", ".next", ".cache", ".turbo"]);
const typescript = /\.(?:tsx?|mts|cts)$/i;
const mib = 1024 * 1024;

export function captureProject(root: string, projectId: string, options: Limits = {}): ProjectSnapshot {
	const { signal, maxFiles = 1000, maxFileBytes = mib, maxBytes = 16 * mib, timeoutMs = 10000, metadata } = options;
	const deadline = performance.now() + timeoutMs;
	function check() {
		if (signal?.aborted) throw new AnalysisError("cancelled", "Capture cancelled");
		if (performance.now() >= deadline) throw new AnalysisError("timeout", "Capture timed out");
	}
	check();
	const meta = metadata === undefined ? undefined : parseMetadata(metadata);
	const sourceType = meta?.sourceType ?? "real";
	const snapshot: ProjectSnapshot = { projectId, sourceType, files: [], filesSkipped: 0, gaps: [] };
	const gaps = new Set<ProjectSnapshot["gaps"][number]>();
	if (metadata !== undefined) {
		snapshot.metadata = metadata;
		if (sourceType === "real") gaps.add("excerpt");
	}
	let bytes = 0;
	let entries = 0;
	let foundSource = false;
	try {
		const base = checkedRoot(root);
		for (const [name, key] of [
			["package.json", "manifest"],
			["package-lock.json", "lock"],
		] as const) {
			check();
			if (lstatSync(join(base, name), { throwIfNoEntry: false })) snapshot[key] = safeRead(base, name);
		}
		// Bound directory enumeration too. A tree of non-source files should not bypass the scan limits.
		const queue = [""];
		for (const parent of queue) {
			check();
			const dir = opendirSync(parent ? checkedPath(base, parent) : base);
			try {
				for (let item = dir.readSync(); item; item = dir.readSync()) {
					check();
					if (++entries > 20000) {
						gaps.add("entry_limit");
						break;
					}
					if (excluded.has(item.name.toLowerCase())) continue;
					const file = parent ? `${parent}/${item.name}` : item.name;
					if (item.isSymbolicLink()) denied();
					if (item.isDirectory()) {
						// A nested package can resolve a different version of the same import.
						if (lstatSync(join(checkedPath(base, file), "package.json"), { throwIfNoEntry: false })) {
							gaps.add("nested_package");
							continue;
						}
						queue.push(file);
						continue;
					}
					const config = /^tsconfig(?:\..+)?\.json$/i.test(item.name);
					if (!config && !typescript.test(file)) continue;
					const path = checkedPath(base, file);
					const stat = lstatSync(path);
					if (!stat.isFile() || stat.nlink !== 1) denied();
					if (file === meta?.sourceFile) foundSource = true;
					if (stat.size > maxFileBytes || bytes + stat.size > maxBytes || snapshot.files.length >= maxFiles) {
						gaps.add(
							stat.size > maxFileBytes
								? "file_size_limit"
								: bytes + stat.size > maxBytes
									? "byte_limit"
									: "file_limit",
						);
						snapshot.filesSkipped++;
						continue;
					}
					bytes += stat.size;
					const source = readText(path, stat);
					if (config) {
						// Do not follow tsconfig references or resolve project-specific aliases.
						if (/"(?:paths|baseUrl|extends)"\s*:/.test(source)) gaps.add("tsconfig_alias");
					} else snapshot.files.push({ file, source });
				}
			} finally {
				dir.closeSync();
			}
			if (entries > 20000) break;
		}
	} catch (error) {
		fileError(error);
	}
	check();
	if (meta && !foundSource && !gaps.has("entry_limit"))
		throw new AnalysisError("snapshot_missing", "Missing project source");
	snapshot.files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
	snapshot.gaps = [...gaps].sort();
	return snapshot;
}

export function readProject(
	directory: string,
	input: { projectId: string; projectSnapshotRef: string },
): ProjectSnapshot {
	const project = parse(load(directory, input.projectSnapshotRef));
	if (!validator.check(project) || project.projectId !== input.projectId)
		throw new AnalysisError("snapshot_invalid", "Invalid project snapshot");
	const sourceType = project.metadata === undefined ? "real" : parseMetadata(project.metadata).sourceType;
	if (
		sourceType !== project.sourceType ||
		(project.filesSkipped > 0 && !project.gaps.length) ||
		(project.metadata !== undefined && sourceType === "real" && !project.gaps.includes("excerpt"))
	)
		throw new AnalysisError("snapshot_invalid", "Invalid project provenance");
	for (const { file } of project.files) {
		if (!validSourcePath(file)) throw new AnalysisError("snapshot_invalid", "Invalid source path");
	}
	return project;
}

export function validSourcePath(file: string) {
	return validPath(file) && typescript.test(file) && !file.split("/").some((part) => excluded.has(part.toLowerCase()));
}

function parse(content: string): unknown {
	try {
		return JSON.parse(content);
	} catch {
		throw new AnalysisError("snapshot_invalid", "Invalid project JSON");
	}
}

function parseMetadata(content: string) {
	const meta = parse(content);
	if (!projectValidator.check(meta) || (meta.sourceType === "real" && !Number.isFinite(Date.parse(meta.collectedAt))))
		throw new AnalysisError("snapshot_invalid", "Invalid project metadata");
	return meta;
}

export function safeRead(root: string, relative: string): string {
	try {
		if (!validPath(relative)) denied();
		const path = checkedPath(checkedRoot(root), relative);
		const stat = lstatSync(path);
		if (!stat.isFile() || stat.nlink !== 1) denied();
		if (stat.size > 16 * mib) throw new AnalysisError("snapshot_invalid", "Input too large");
		return readText(path, stat);
	} catch (error) {
		fileError(error);
	}
}

function validPath(file: string) {
	return file
		.split("/")
		.every((part) => part && !/[\\:\0]|[ .]$/.test(part) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
}

function checkedRoot(root: string) {
	const base = resolve(root);
	if (base.startsWith("\\\\")) denied();
	const ancestors = [];
	for (let path = base; dirname(path) !== path; path = dirname(path)) ancestors.push(path);
	for (const path of ancestors.reverse()) {
		if (!lstatSync(path).isDirectory()) denied();
	}
	return base;
}

function checkedPath(base: string, file: string) {
	if (!validPath(file)) denied();
	let path = base;
	for (const part of file.split("/")) {
		path = join(path, part);
		if (lstatSync(path).isSymbolicLink()) denied();
	}
	return path;
}

function readText(path: string, stat: { size: number; ino: number; dev: number }) {
	// Recheck identity on the open handle before reading. Windows lacks O_NOFOLLOW.
	const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	try {
		const actual = fstatSync(fd);
		if (actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size !== stat.size || actual.nlink !== 1)
			denied();
		const data = Buffer.alloc(stat.size);
		for (let offset = 0; offset < data.length; ) {
			const count = readSync(fd, data, offset, data.length - offset, null);
			if (!count) throw new AnalysisError("snapshot_invalid", "Unexpected end of file");
			offset += count;
		}
		if (!isUtf8(data)) throw new AnalysisError("snapshot_invalid", "Invalid UTF-8");
		return data.toString("utf8");
	} finally {
		closeSync(fd);
	}
}

function denied(): never {
	throw new AnalysisError("scope_denied", "project_access_denied");
}

function fileError(error: unknown): never {
	if (error instanceof AnalysisError) throw error;
	if (error instanceof Error && "code" in error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR")
			throw new AnalysisError("snapshot_missing", "Missing project input");
		if (error.code === "EACCES" || error.code === "EPERM" || error.code === "ELOOP") denied();
	}
	throw new AnalysisError("snapshot_invalid", "Unreadable project input");
}
