// Publish immutable UTF-8 snapshots before committing references in Durable.
import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AnalysisError } from "../tools/protocol.ts";

export function snapshotPath(directory: string, ref: string) {
	if (!/^[a-f0-9]{64}$/.test(ref)) throw new AnalysisError("invalid_input", "Invalid snapshot reference");
	return join(directory, "snapshots", `${ref}.json`);
}

export function save(directory: string, content: string) {
	const ref = createHash("sha256").update(content).digest("hex");
	const folder = join(directory, "snapshots");
	const path = snapshotPath(directory, ref);
	mkdirSync(folder, { recursive: true });
	if (lstatSync(folder).isSymbolicLink()) throw new AnalysisError("scope_denied", "Untrusted snapshot folder");
	if (lstatSync(path, { throwIfNoEntry: false })) load(directory, ref);
	else {
		// Only the guard holder writes here. An interruption can leave an unreferenced temporary file.
		const temp = `${path}.${randomUUID()}.tmp`;
		writeFileSync(temp, content, { flag: "wx", mode: 0o600, flush: true });
		renameSync(temp, path);
	}
	return ref;
}

export function load(directory: string, ref: string) {
	const path = snapshotPath(directory, ref);
	try {
		if (lstatSync(join(directory, "snapshots")).isSymbolicLink())
			throw new AnalysisError("scope_denied", "Untrusted snapshot folder");
		const stat = lstatSync(path);
		if (!stat.isFile() || stat.nlink !== 1) throw new AnalysisError("scope_denied", "Untrusted snapshot");
		const bytes = readFileSync(path);
		if (!isUtf8(bytes) || createHash("sha256").update(bytes).digest("hex") !== ref)
			throw new AnalysisError("snapshot_invalid", "Snapshot digest mismatch");
		return bytes.toString("utf8");
	} catch (error) {
		if (error instanceof AnalysisError) throw error;
		if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))
			throw new AnalysisError("snapshot_missing", "Missing snapshot");
		throw new AnalysisError("snapshot_invalid", "Unreadable snapshot");
	}
}
