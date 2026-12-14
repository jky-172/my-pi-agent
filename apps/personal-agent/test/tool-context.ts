// Isolated, host-bound temporary session for direct tool tests.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { save } from "../src/analysis/store.ts";
import { fixtures } from "../src/dataset.ts";
import { captureProject, type ProjectSnapshot, safeRead } from "../src/tools/project.ts";
import type { ToolContext } from "../src/tools/protocol.ts";

export function toolContext(
	t: TestContext,
	overrides: Partial<ProjectSnapshot> = {},
	packageName = "example-sdk",
	projectId = "project-b",
): ToolContext {
	const directory = mkdtempSync(join(tmpdir(), "personal-tools-"));
	t.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
	const root = join(fixtures, "projects", projectId);
	const project = captureProject(root, projectId, { metadata: safeRead(root, "snapshot.json") });
	const projectSnapshotRef = save(directory, JSON.stringify({ ...project, ...overrides }));
	const input = { ownerId: "owner", projectId, projectSnapshotRef, packageName, targetVersion: "2.0.0" };
	return {
		directory,
		input,
		authorize: (scope) =>
			scope.ownerId === "owner" && scope.projectId === projectId && scope.projectSnapshotRef === projectSnapshotRef,
	};
}
