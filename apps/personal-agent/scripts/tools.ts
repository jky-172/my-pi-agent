// Offline by default. Only the explicit github command binds a network transport.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	type AnalysisInput,
	demoAccess,
	demoRequest,
	freezeGithubInput,
	freezeInput,
	verifySnapshots,
} from "../src/analysis/snapshots.ts";
import type { AnalysisTrace } from "../src/analysis/task.ts";
import { fixtures } from "../src/dataset.ts";
import { type Agent, requireManualSession, withAgent } from "../src/runtime/startup.ts";
import { fetchReleaseRange, readRelease } from "../src/tools/fetch-release-range.ts";
import { createUsageSearch } from "../src/tools/find-symbol-usage.ts";
import { readDependency } from "../src/tools/read-dependency.ts";
import { runToolRecovery } from "./analysis-experiment.ts";
import { toolMetrics } from "./tool-metrics.ts";

const yaml = { ownerId: "demo", analysisId: "yaml-291", projectId: "pi", packageName: "yaml", targetVersion: "2.9.1" };

function offline(directory: string, project: string) {
	return freezeInput(
		directory,
		project === "pi" ? { ...yaml, releaseIds: ["yaml-291"] } : demoRequest(`demo-${project}`, project),
	);
}

export async function inspectAnalysis(agent: Agent, input: AnalysisInput) {
	if (!agent.authorize(input)) throw new Error("scope_denied");
	const { taskId } = await agent.submitAnalysis(input);
	agent.harness.resume();
	await agent.harness.waitForTask(taskId, context);
	const saved = await agent.lookupAnalysis(input.ownerId, input.analysisId);
	if (!saved?.report) {
		const outcome = saved?.state.outcome;
		throw new Error(outcome?.status === "failed" ? outcome.error.message : "Analysis did not complete");
	}
	const range = saved.evidence.find((e) => e.kind === "load_releases")?.value;
	assert(range);
	if (!agent.authorize(input)) throw new Error("scope_denied");
	verifySnapshots(agent.directory, input, range);
	const { packageName } = input;
	const search = createUsageSearch({ directory: agent.directory, input, authorize: agent.authorize });
	const query = { packageName, exportName: "parse" };
	// These independent controls never flow back into the assessment.
	const broad = await search.findSymbolUsage(query);
	assert.equal(broad.kind, "ok");
	const exact = await search.findSymbolUsage({ ...query, importPath: `${packageName}/legacy` });
	assert.equal(exact.kind, "ok");
	return {
		report: saved.report,
		evidence: saved.evidence,
		control: {
			matches: broad.matches,
			coverage: broad.coverage,
			packageHits: broad.matches.length,
			legacyHits: exact.matches.length,
			parses: search.stats.parses,
		},
	};
}

async function main(command: string, arg?: string, path?: string) {
	if (command === "recovery") return runToolRecovery();
	if (command === "github" || command === "replay") {
		if (!arg) throw new Error("请提供独立的实验数据目录");
		const trace: AnalysisTrace[] = [];
		let grantedRef: string | undefined;
		return withAgent(
			arg,
			async (agent) => {
				if (command === "github") await requireManualSession(agent.harness);
				const previous = await agent.lookupAnalysis(yaml.ownerId, yaml.analysisId);
				if (command === "replay" && !previous?.report) throw new Error("缺少已完成的 GitHub 分析");
				const input =
					previous?.input ??
					freezeGithubInput(agent.directory, yaml, {
						...yaml,
						root: join(fixtures, "projects/pi"),
						kind: "excerpt",
					});
				if (input.source !== "github") throw new Error("数据目录中的任务不属于网络实验");
				grantedRef = input.projectSnapshotRef;
				if (!agent.authorize(input)) throw new Error("scope_denied");
				const result = previous?.report
					? { report: previous.report, evidence: previous.evidence }
					: await inspectAnalysis(agent, input);
				const range = result.evidence.find((e) => e.kind === "load_releases")?.value;
				assert(range);
				if (previous?.report) verifySnapshots(agent.directory, input, range);
				const selected = range.releases.map((r) => readRelease(agent.directory, r.snapshotRef).release);
				if (!selected.length || range.coverage.status === "incomplete") process.exitCode = 1;
				return {
					...result,
					selected,
					tools: trace.flatMap((e) => (e.tool ? [e.tool] : [])),
					reused: !!previous?.report,
				};
			},
			{
				tools: {
					authorize: (scope) =>
						scope.ownerId === yaml.ownerId &&
						scope.projectId === yaml.projectId &&
						scope.packageName === yaml.packageName &&
						scope.projectSnapshotRef === grantedRef,
					githubRequest: command === "github" ? fetch : undefined,
				},
				onTrace: (e) => {
					if (e.kind === "failed") console.error(e.error, trace.at(-1)?.tool);
					trace.push(e);
				},
			},
		);
	}
	const directory = mkdtempSync(join(tmpdir(), "tool-demo-"));
	try {
		return await withAgent(directory, async (agent) => {
			if (command === "ab") {
				const rows = [];
				for (const project of ["project-a", "project-b"])
					rows.push(await inspectAnalysis(agent, offline(directory, project)));
				return rows;
			}
			const project = arg ?? "project-b";
			const input = offline(directory, project);
			if (command === "real") return inspectAnalysis(agent, input);
			const ctx = { directory, input, authorize: demoAccess };
			const source = { kind: "offline" as const, refs: input.releaseSnapshotRefs };
			if (command === "metrics") return toolMetrics(ctx, source);
			const { packageName, targetVersion } = input;
			const search = createUsageSearch(ctx);
			if (command === "index") return search.getIndex();
			if (command === "find_symbol_usage")
				return search.findSymbolUsage({ packageName, exportName: "parse", ...(path && { importPath: path }) });
			const dep = readDependency({ packageName }, ctx);
			if (command === "read_dependency" || dep.kind !== "ok") return dep;
			if (command === "fetch_release_range")
				return fetchReleaseRange({ packageName, targetVersion }, ctx, dep, source);
			throw new Error("Unknown command");
		});
	} finally {
		rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
	}
}

if (import.meta.main) {
	const [, , command, arg, path] = process.argv;
	const result = await main(command, command === "real" ? "pi" : arg, path);
	console.log(JSON.stringify(result, null, 2));
}
