// Host capabilities never come from a tool's JSON arguments.
import { compile, obj, oneOf, type Static, str } from "@earendil-works/pi-schema";

export const toolNames = ["read_dependency", "fetch_release_range", "find_symbol_usage"] as const;
export type ToolName = (typeof toolNames)[number];

export type Upstream = { packageName: string; repository: string; tag: "version" | "package" };
export const upstreams: readonly Upstream[] = [
	{ packageName: "example-sdk", repository: "synthetic/example-sdk", tag: "version" },
	{ packageName: "yaml", repository: "eemeli/yaml", tag: "version" },
	{ packageName: "execa", repository: "sindresorhus/execa", tag: "version" },
	{ packageName: "semver", repository: "npm/node-semver", tag: "version" },
	{ packageName: "glob", repository: "isaacs/node-glob", tag: "version" },
];

export type ProjectScope = {
	source?: "offline" | "github";
	ownerId: string;
	projectId: string;
	projectSnapshotRef: string;
	packageName: string;
	targetVersion: string;
};

export type ToolContext = {
	directory: string;
	input: ProjectScope;
	authorize: (scope: ProjectScope) => boolean;
	allowTool?: (scope: ProjectScope, name: ToolName) => boolean;
	allowRepository?: (scope: ProjectScope, repository: string) => boolean;
	signal?: AbortSignal;
	timeoutMs?: number;
	deadline?: number;
};

export const packageNameSchema = str({ pattern: "^(?:@[a-z0-9_-]+/)?[a-z0-9][a-z0-9._-]*$", maxLength: 214 });
const part = "(?:0|[1-9][0-9]{0,14})";
export const stableVersion = str({ pattern: `^${part}\\.${part}\\.${part}$`, maxLength: 47 });
export const stable = compile(stableVersion);
export const digest = str({ pattern: "^[a-f0-9]{64}$" });
export const failureKinds = oneOf(["not_found", "unavailable", "scope_denied", "invalid_input", "cancelled"]);
export const failureSchema = obj({
	kind: failureKinds,
	reason: str(),
});
export type Failure = Static<typeof failureSchema>;

type ErrorCode =
	| "invalid_input"
	| "snapshot_missing"
	| "snapshot_invalid"
	| "dependency_not_found"
	| "evidence_missing"
	| "request_conflict"
	| "scope_denied"
	| "cancelled"
	| "timeout"
	| "unavailable";

export class AnalysisError extends Error {
	readonly code: ErrorCode;

	constructor(code: ErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

// A task may need permission to inspect existing release evidence without requesting a fresh HTTP call.
export function checkTaskAccess(ctx: ToolContext): Failure | undefined {
	return checkAccess(ctx, ctx.input.packageName) ?? checkRepository(ctx);
}

export function checkAccess(
	ctx: ToolContext,
	packageName: string,
	tool?: ToolName,
	upstream?: Upstream,
): Failure | undefined {
	if (ctx.signal?.aborted) return { kind: "cancelled", reason: "cancelled" };
	// Check the clock as well as the timer. Synchronous work may have kept the abort callback off the event loop.
	if (ctx.deadline !== undefined && Date.now() >= ctx.deadline) return { kind: "unavailable", reason: "task_timeout" };
	try {
		if (packageName !== ctx.input.packageName || !ctx.authorize(ctx.input))
			return { kind: "scope_denied", reason: "project_access_denied" };
		// The range consumes the locked version, including when it came from a previous run.
		if (
			tool &&
			ctx.allowTool &&
			(!ctx.allowTool(ctx.input, tool) ||
				(tool === "fetch_release_range" && !ctx.allowTool(ctx.input, "read_dependency")))
		)
			return { kind: "scope_denied", reason: "tool_access_denied" };
	} catch {
		return { kind: "scope_denied", reason: "authorization_failed" };
	}
	if ((ctx.timeoutMs ?? 1) <= 0) return { kind: "unavailable", reason: "timeout" };
	if (tool === "fetch_release_range") return checkRepository(ctx, upstream);
}

function checkRepository(ctx: ToolContext, upstream?: Upstream): Failure | undefined {
	const registered = upstreams.find((item) => item.packageName === ctx.input.packageName);
	const actual = upstream ?? registered;
	// The offline monorepo adapter can supply a synthetic registration. Live repositories are fixed.
	if (
		!actual ||
		actual.packageName !== ctx.input.packageName ||
		(actual.repository.startsWith("synthetic/")
			? ctx.input.source === "github"
			: actual.repository !== registered?.repository)
	)
		return { kind: "scope_denied", reason: "upstream_denied" };
	try {
		if (ctx.allowRepository && !ctx.allowRepository(ctx.input, actual.repository))
			return { kind: "scope_denied", reason: "repository_access_denied" };
	} catch {
		return { kind: "scope_denied", reason: "authorization_failed" };
	}
}

export function snapshotFailure(error: unknown): Failure {
	if (!(error instanceof AnalysisError)) throw error;
	if (error.code === "scope_denied") return { kind: "scope_denied", reason: "project_access_denied" };
	if (error.code === "cancelled") return { kind: "cancelled", reason: "cancelled" };
	return { kind: "unavailable", reason: error.code };
}
