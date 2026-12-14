// Bind one analysis to Pi Agent Core. Only summaries and safe status fields enter the transcript.
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { compile } from "@earendil-works/pi-schema";
import { packageOf } from "../analysis/import-index.ts";
import {
	fetchReleaseRange,
	type ReleaseRange,
	type ReleaseSource,
	releaseOutput,
	releaseParams,
} from "./fetch-release-range.ts";
import { createUsageSearch, type UsageResult, usageOutput, usageParams } from "./find-symbol-usage.ts";
import { validSourcePath } from "./project.ts";
import {
	AnalysisError,
	checkAccess,
	type Failure,
	type ProjectScope,
	type ToolContext,
	upstreams,
} from "./protocol.ts";
import { type Dependency, dependencyOutput, dependencyParams, readDependency } from "./read-dependency.ts";
import { observeTool, type ToolTrace } from "./trace.ts";

type Outcome = Dependency | ReleaseRange | UsageResult | Failure;
type Details = { kind: Outcome["kind"] };
type Tools = [
	AgentTool<typeof dependencyParams, Details> & { name: "read_dependency" },
	AgentTool<typeof releaseParams, Details> & { name: "fetch_release_range" },
	AgentTool<typeof usageParams, Details> & { name: "find_symbol_usage" },
];

// Owned by one task. A caller can resume from committed tool results without replaying their I/O.
export type ToolFacts = { scope: ProjectScope; dependency?: Dependency; range?: ReleaseRange; queries: UsageResult[] };

// Restrict Pi's executable set as well as the declarations it sends to the model.
export function registeredAgentTools(
	context: ToolContext,
	source: ReleaseSource,
	onTrace?: (event: ToolTrace) => void,
	facts?: ToolFacts,
) {
	const tools = createAgentTools(context, source, onTrace, facts);
	return tools.filter(({ name }) => !checkAccess(context, context.input.packageName, name));
}

const incomplete = { kind: "unavailable", reason: "incomplete_evidence" } as const;

export function createAgentTools(
	context: ToolContext,
	source: ReleaseSource,
	onTrace?: (event: ToolTrace) => void,
	facts?: ToolFacts,
): Tools {
	const ctx = { ...context, input: { ...context.input } };
	if (facts) verifyScope(ctx.input, facts);
	const search = createUsageSearch(ctx);
	let dependency = facts?.dependency;

	function withSignal(signal?: AbortSignal): ToolContext {
		if (!signal) return ctx;
		return { ...ctx, signal: ctx.signal ? AbortSignal.any([ctx.signal, signal]) : signal };
	}

	return [
		{
			name: "read_dependency",
			label: "读取锁定版本",
			description:
				"分析前用 packageName 查询授权项目的 npm 声明范围与锁定版本。版本来自锁文件，未检查 node_modules。节选可能缺少声明。",
			parameters: dependencyParams,
			prepareArguments: strictArguments(dependencyParams),
			outputSchema: dependencyOutput,
			executionMode: "sequential",
			replay: "safe",
			async execute(id, params, signal) {
				const call = withSignal(signal);
				const denied = checkAccess(call, params.packageName, "read_dependency");
				const cached = denied ? undefined : facts?.dependency;
				if (cached && cached.evidence.coverage !== "direct") return reply(incomplete);
				const result =
					cached ??
					(await observeTool("read_dependency", () => denied ?? readDependency(params, call), onTrace, id).catch(
						unavailable,
					));
				if (result.kind !== "ok") return reply(result);
				dependency = result;
				if (facts) facts.dependency = result;
				return reply(result, {
					packageName: result.packageName,
					declaredVersion: result.declaredVersion,
					installedVersion: result.installedVersion,
					coverage: result.evidence.coverage,
					ref: `${result.projectSnapshotRef}/package-lock.json#${result.evidence.packageEntry}`,
				});
			},
		},
		{
			name: "fetch_release_range",
			label: "查询发布区间",
			description:
				"read_dependency 成功后，用相同 packageName 和已确认的稳定版 targetVersion 查询 (锁定版本, 目标版本] 的 Release 引用。采集完整也不能保证覆盖所有 npm 版本，缺少记录不能判定安全。",
			parameters: releaseParams,
			prepareArguments: strictArguments(releaseParams),
			outputSchema: releaseOutput,
			executionMode: "sequential",
			replay: source.kind === "offline" ? "safe" : "never",
			async execute(id, params, signal) {
				const call = withSignal(signal);
				const denied = checkAccess(call, params.packageName, "fetch_release_range");
				const cached = !denied && params.targetVersion === ctx.input.targetVersion ? facts?.range : undefined;
				if (cached && cached.coverage.status !== "complete") return reply(incomplete);
				const result =
					cached ??
					(await observeTool(
						"fetch_release_range",
						async () => {
							if (denied) return denied;
							if (!dependency) return { kind: "invalid_input" as const, reason: "read_dependency_required" };
							return fetchReleaseRange(params, call, dependency, source);
						},
						onTrace,
						id,
					).catch(unavailable));
				if (result.kind !== "ok") return reply(result);
				if (facts) facts.range = result;
				const { status, versionHistory, gaps } = result.coverage;
				return reply(result, {
					packageName: result.packageName,
					installedVersion: result.installedVersion,
					targetVersion: result.targetVersion,
					coverage: status,
					versionHistory,
					gaps,
					total: result.releases.length,
					releases: result.releases
						.slice(0, 3)
						.map(({ version, releaseId, snapshotRef }) => ({ version, releaseId, snapshotRef })),
				});
			},
		},
		{
			name: "find_symbol_usage",
			label: "定位命名导入",
			description:
				"用 packageName 和上游 exportName 查 TypeScript 静态命名导入、别名与行列。仅在上游明确入口时传完整 importPath。缺路径时只作候选，扫描不完整不能排除影响，导入不能证明执行。",
			parameters: usageParams,
			prepareArguments: strictArguments(usageParams),
			outputSchema: usageOutput,
			executionMode: "sequential",
			replay: "safe",
			async execute(id, params, signal) {
				const denied = checkAccess(withSignal(signal), params.packageName, "find_symbol_usage");
				const cached = denied
					? undefined
					: facts?.queries.find(
							({ query }) =>
								query.packageName === params.packageName &&
								query.exportName === params.exportName &&
								query.importPath === params.importPath,
						);
				if (cached && cached.coverage.status !== "complete") return reply(incomplete);
				const result =
					cached ??
					(await observeTool(
						"find_symbol_usage",
						() => denied ?? search.findSymbolUsage(params, signal),
						onTrace,
						id,
					).catch(unavailable));
				if (result.kind !== "ok") return reply(result);
				if (!cached) facts?.queries.push(result);
				return reply(result, {
					coverage: result.coverage,
					snapshotRef: result.projectSnapshotRef,
					total: result.matches.length,
					matches: result.matches.slice(0, 3).map(({ importPath, exportName, localName, file, line, column }) => ({
						importPath: short(importPath),
						exportName,
						localName: short(localName),
						file: short(file),
						line,
						column,
					})),
				});
			},
		},
	];
}

export function verifyScope(input: ProjectScope, facts: ToolFacts) {
	const { scope, dependency, range, queries } = facts;
	if (
		input.ownerId !== scope.ownerId ||
		input.projectId !== scope.projectId ||
		input.projectSnapshotRef !== scope.projectSnapshotRef ||
		input.packageName !== scope.packageName ||
		input.targetVersion !== scope.targetVersion ||
		input.source !== scope.source ||
		(dependency &&
			(dependency.projectSnapshotRef !== input.projectSnapshotRef ||
				dependency.packageName !== input.packageName)) ||
		(range &&
			(range.installedVersion !== dependency?.installedVersion ||
				range.targetVersion !== input.targetVersion ||
				range.packageName !== input.packageName ||
				!upstreams.some((item) => item.packageName === input.packageName && item.repository === range.repository) ||
				range.releases.some((release) => release.repository !== range.repository) ||
				(input.source && range.coverage.source !== input.source))) ||
		queries.some(
			({ projectSnapshotRef, query, matches }) =>
				projectSnapshotRef !== input.projectSnapshotRef ||
				query.packageName !== input.packageName ||
				(query.importPath !== undefined && packageOf(query.importPath) !== query.packageName) ||
				matches.some(
					(match) =>
						!validSourcePath(match.file) ||
						match.packageName !== query.packageName ||
						match.exportName !== query.exportName ||
						packageOf(match.importPath) !== query.packageName ||
						(query.importPath !== undefined && match.importPath !== query.importPath) ||
						match.evidenceRef !== `${projectSnapshotRef}/${match.file}#L${match.line}C${match.column}`,
				),
		)
	)
		throw new AnalysisError("scope_denied", "evidence_scope_mismatch");
}

const hostFields = new Set([
	"ownerId",
	"userId",
	"projectId",
	"projectSnapshotRef",
	"taskId",
	"analysisId",
	"root",
	"directory",
	"path",
	"file",
	"cwd",
	"url",
	"repository",
	"source",
	"token",
	"apiKey",
	"githubToken",
	"authorization",
	"headers",
	"allowedTools",
	"allowedRepositories",
	"policy",
	"skillVersion",
	"agent",
	"budget",
	"maxModelAttempts",
	"maxToolCalls",
	"maxOutputTokens",
	"requestTimeoutMs",
	"toolTimeoutMs",
	"taskTimeoutMs",
]);

// The model can propose a package, version and symbol. Host fields always represent a scope violation.
export function overridesScope(raw: unknown) {
	return !!raw && typeof raw === "object" && Object.keys(raw).some((name) => hostFields.has(name));
}

// Core validation errors can echo the whole argument object. Reject extras and coercions before that step.
function strictArguments<S extends object>(schema: S) {
	const { check } = compile(schema);
	return (raw: unknown) => {
		if (overridesScope(raw)) throw new Error("scope_denied");
		if (!check(raw)) throw new Error("invalid_input");
		return raw;
	};
}

// Core would otherwise send exception messages, including local paths, back to the provider.
function unavailable(): Failure {
	return { kind: "unavailable", reason: "tool_failure" };
}

function short(value: string) {
	return value.length <= 160 ? value : `${value.slice(0, 159)}…`;
}

function reply(result: Outcome, summary?: object): AgentToolResult<Details> {
	const { kind } = result;
	return {
		content: [
			{ type: "text", text: JSON.stringify(kind === "ok" ? { kind, ...summary } : { kind, reason: result.reason }) },
		],
		details: { kind },
		structuredContent: result,
		isError: kind !== "ok",
	};
}
