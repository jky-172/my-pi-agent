// Compare index reuse and Pi's model-facing text on one host-authorized offline fixture.
import assert from "node:assert/strict";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { compile } from "@earendil-works/pi-schema";
import { load } from "../src/analysis/store.ts";
import { releaseValidator } from "../src/dataset.ts";
import { createAgentTools } from "../src/tools/agent-tools.ts";
import { type ReleaseSource, releaseOutput } from "../src/tools/fetch-release-range.ts";
import { createUsageSearch, type UsageResult } from "../src/tools/find-symbol-usage.ts";
import { readProject } from "../src/tools/project.ts";
import { checkAccess, type ToolContext } from "../src/tools/protocol.ts";
import { dependencyOutput } from "../src/tools/read-dependency.ts";

export async function toolMetrics(ctx: ToolContext, source: ReleaseSource) {
	assert.equal(source.kind, "offline");
	const { packageName } = ctx.input;
	const broad = { packageName, exportName: "parse" };
	const queries = [broad, { ...broad, importPath: packageName }, { ...broad, importPath: `${packageName}/legacy` }];
	const plan = Array.from({ length: 24 }, (_, i) => queries[i % queries.length]);
	const rebuild = await measure(ctx, plan, "rebuild");
	const reuse = await measure(ctx, plan, "reuse");
	assert.deepEqual(rebuild.rows, reuse.rows);
	return {
		projectSnapshotRef: ctx.input.projectSnapshotRef,
		queries: plan.length,
		identical: true,
		hits: reuse.rows.reduce((n, row) => n + row.matches.length, 0),
		rebuild: rebuild.metrics,
		reuse: reuse.metrics,
		utf8: await measureContent(ctx, source, reuse.rows[0]),
	};
}

type Facts = Pick<UsageResult, "query" | "matches" | "coverage">;

async function measure(ctx: ToolContext, plan: Facts["query"][], mode: "reuse" | "rebuild") {
	const rows: Facts[] = [];
	const start = performance.now();
	const searches = Array.from({ length: mode === "reuse" ? 1 : plan.length }, () => createUsageSearch(ctx));
	for (const [i, query] of plan.entries()) {
		const result = await searches[i % searches.length].findSymbolUsage(query);
		assert.equal(result.kind, "ok");
		rows.push({ query: result.query, matches: result.matches, coverage: result.coverage });
	}
	const totalMs = performance.now() - start;
	const metrics = { reads: 0, parses: 0, buildMs: 0, queryMs: 0, totalMs };
	for (const { stats } of searches) {
		metrics.reads += stats.reads;
		metrics.parses += stats.parses;
		metrics.buildMs += stats.buildMs;
		metrics.queryMs += stats.queryMs;
	}
	return { rows, metrics };
}

async function measureContent(ctx: ToolContext, source: Extract<ReleaseSource, { kind: "offline" }>, facts: Facts) {
	const { packageName, targetVersion, projectSnapshotRef } = ctx.input;
	const [read, fetchRange, find] = createAgentTools(ctx, source);
	const dependency = await read.execute("metrics-read", { packageName });
	const range = await fetchRange.execute("metrics-fetch", { packageName, targetVersion });
	const usage = await find.execute("metrics-find", facts.query);
	const locked = dependency.structuredContent;
	const selected = range.structuredContent;
	assert(compile(dependencyOutput).check(locked) && locked.kind === "ok");
	assert(compile(releaseOutput).check(selected) && selected.kind === "ok");
	assert.equal(checkAccess(ctx, packageName), undefined);
	const project = readProject(ctx.directory, ctx.input);
	let recordBytes = 0;
	let bodyBytes = 0;
	for (const ref of source.refs) {
		const raw = load(ctx.directory, ref);
		const snapshot: unknown = JSON.parse(raw);
		assert(releaseValidator.check(snapshot));
		recordBytes += Buffer.byteLength(raw);
		bodyBytes += Buffer.byteLength(snapshot.release.rawBody ?? "");
	}
	const releases = selected.releases.map(({ releaseId, version, snapshotRef }) => ({
		releaseId,
		version,
		snapshotRef,
	}));
	const matches = facts.matches.map(({ file, line, column, importPath, exportName, localName }) => ({
		file,
		line,
		column,
		importPath,
		exportName,
		localName,
	}));
	return {
		read_dependency: {
			rawBytes: Buffer.byteLength(project.manifest ?? "") + Buffer.byteLength(project.lock ?? ""),
			...checkedText(
				dependency,
				{
					packageName,
					installedVersion: locked.installedVersion,
					declaredVersion: locked.declaredVersion,
					ref: `${projectSnapshotRef}/package-lock.json#${locked.evidence.packageEntry}`,
				},
				1,
			),
		},
		fetch_release_range: {
			rawBytes: recordBytes,
			bodyBytes,
			...checkedText(
				range,
				{
					packageName,
					installedVersion: locked.installedVersion,
					targetVersion,
					coverage: selected.coverage.status,
					versionHistory: selected.coverage.versionHistory,
					releases,
				},
				releases.length,
			),
		},
		find_symbol_usage: {
			rawBytes: project.files.reduce((n, file) => n + Buffer.byteLength(file.source), 0),
			...checkedText(usage, { snapshotRef: projectSnapshotRef, coverage: facts.coverage, matches }, matches.length),
		},
	};
}

// Measure only text that the adapter presents to a model, without provider-specific framing or token estimates.
function checkedText(result: AgentToolResult<unknown>, required: object, references: number) {
	assert(!result.isError);
	assert.equal(result.content.length, 1);
	const block = result.content[0];
	assert.equal(block.type, "text");
	assert.partialDeepStrictEqual(JSON.parse(block.text), { kind: "ok", ...required });
	return { contentBytes: Buffer.byteLength(block.text), references, requiredFieldsPresent: true };
}
