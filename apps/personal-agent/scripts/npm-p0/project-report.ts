// Render immutable per-request files. Replay rebuilds their contents and never repairs a missing file.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tokenTotals } from "../../src/agent/budget.ts";
import { distinctSites } from "../../src/analysis/call-index.ts";
import { safeRead } from "../../src/tools/project.ts";
import type { Prepared } from "./ab-plan.ts";
import { storeOnce } from "./ab-session.ts";
import { base } from "./inputs.ts";
import { type Grant, hash, paid, projectMode, retest } from "./projects.ts";
import { replay } from "./recompute.ts";
import type { Run } from "./session.ts";
import { checksums, verifyStatic, versions } from "./static.ts";

export type Action = "analyze" | "resume" | "replay";

export function locations(p: Prepared) {
	const {
		prediction: { grant, ranked, gaps, scanned, configRef, status },
		plan,
	} = p;
	const groups = { production: 0, test: 0, config: 0 };
	const all = ranked.map((site) => {
		groups[site.group]++;
		const binding = ranked.find(
			(b) =>
				b.kind === "import" &&
				b.file === site.file &&
				b.localName === site.localName &&
				b.entry === site.entry &&
				b.exportName === site.exportName,
		);
		assert(binding, "missing_binding");
		return {
			...site,
			packageName: grant.packageName,
			sourceSha256: plan.sides.A.files[site.file],
			importRef: binding.evidenceRef,
		};
	});
	const excluded = Object.keys(plan.sides.A.files)
		.filter((f) => /\.[cm]?[jt]sx?$/i.test(f) && !Object.hasOwn(plan.sources, f))
		.sort();
	return {
		version: versions.locations,
		root: ".",
		excluded,
		scanned,
		gaps,
		groups,
		status,
		configRef,
		all,
		distinctLines: distinctSites(ranked).length,
	};
}

export function deliver(
	folder: string,
	action: Action,
	markdown: string,
	evidence: object,
	trace: object[],
	extra: string[] = [],
) {
	const files: Record<string, string> = {
		"report.md": `${markdown.trimEnd()}\n`,
		"evidence.json": `${JSON.stringify(evidence, null, 2)}\n`,
		"trace.jsonl": `${trace.map((row) => JSON.stringify(row)).join("\n")}\n`,
	};
	if (action !== "replay" && !existsSync(folder)) mkdirSync(folder, { recursive: true });
	const sealed = existsSync(join(folder, "checksums.json"));
	for (const [name, text] of Object.entries(files)) {
		if (action !== "replay" && !sealed) storeOnce(folder, name, text);
		assert.equal(hash(safeRead(folder, name)), hash(text), "report_mismatch");
	}
	const sums = checksums(folder, [...Object.keys(files), ...extra]);
	if (action !== "replay" && !sealed) storeOnce(folder, "checksums.json", `${JSON.stringify(sums, null, 2)}\n`);
	assert.deepEqual(JSON.parse(safeRead(folder, "checksums.json")), sums, "report_digest");
	return hash(safeRead(folder, "checksums.json"));
}

export async function requestReport(
	archive: string,
	id: string,
	allowed: Grant[],
	action: Action,
	output = join(base, "requests"),
) {
	const result = await replay(archive, id, allowed);
	const source = join(archive, projectMode(id), id);
	const data: Run = JSON.parse(safeRead(source, "run.json"));
	const {
		binding: { input, grant, mode },
		dependency,
		report,
		journal,
		range,
		diagnostic,
	} = data;
	const folder = join(output, id);
	// Historical Release-only captures predate the four-file contract.
	const historical = ["go-public", "js-public", "pi-offline", paid.analysisId, retest.analysisId];
	if (action === "replay" && historical.includes(id) && !existsSync(folder)) return result;
	assert(journal);
	const linked = grant.kind === "project" ? await linkedStatic(data, allowed) : null;
	const from = dependency?.installedVersion ?? "unknown";
	const trace = [
		{
			kind: "source",
			id,
			mode,
			snapshot: input.projectSnapshotRef,
			sha256: hash(safeRead(source, "checksums.json")),
		},
		...journal.preparation.map((record) => ({ kind: "preparation", record })),
		...journal.attempts.map((record) => ({ kind: "attempt", record })),
		...journal.calls.map((record) => ({ kind: "tool", record })),
		{ kind: "outcome", status: result.status, stop: journal.stop ?? null },
	];
	const evidence = {
		version: "release-report-1",
		id,
		mode,
		grant,
		from,
		target: input.targetVersion,
		source: trace[0],
		diagnostic,
		range,
		report,
		stop: journal.stop ?? null,
		tokens: tokenTotals(journal.attempts),
		packageDiff: linked?.api ?? "not_run",
		locations: linked?.locations ?? null,
		execution: "not_run",
	};
	const markdown = [
		`# ${grant.repo} · ${grant.packageName} ${from} → ${input.targetVersion}`,
		"",
		`提交 \`${grant.sha}\`。输入为 ${grant.kind}，模型通道为 ${mode}，任务为 ${id}。`,
		`发布说明 ${range?.releases.length ?? 0} 条，覆盖 ${range?.coverage.status ?? "unknown"}，缺口 ${range?.coverage.gaps.join("、") || "无记录"}。`,
		`原报告结论 ${report?.impact.kind ?? "未生成"}，停止原因 ${journal.stop ?? "无"}。本请求未运行 A/B 检查。`,
		...(linked
			? [
					`已匹配同一项目快照的发布包与静态索引，共扫描 ${linked.locations.scanned} 个文件。`,
					...linked.locations.top.map(
						(s) => `- \`${s.file}:${s.line}:${s.column}\` · ${s.kind} · ${s.risk ?? "仅绑定"}`,
					),
				]
			: ["未关联发布包差异。"]),
		"",
		"详见 [证据](evidence.json)、[轨迹](trace.jsonl) 和 [校验值](checksums.json)。",
	].join("\n");
	deliver(folder, action, markdown, evidence, trace);
	return result;
}

async function linkedStatic({ binding: { grant, input } }: Run, allowed: Grant[]) {
	const study = join(base, "days-6-8");
	if (!existsSync(join(study, "seal.json"))) return null;
	assert.equal(
		hash(safeRead(study, "seal.json")),
		"227c7d1b7e2f57f875e6c413931a383ea2dbce525d692085fd98e67ed27124e5",
		"static_digest",
	);
	const { inputs, results } = await verifyStatic(study, "study", allowed);
	const link = inputs.find(
		(i) => i.origin.projectSnapshotRef === input.projectSnapshotRef && i.origin.grant.projectId === grant.projectId,
	);
	if (!link) return null;
	assert.deepEqual(link.origin.grant, grant, "grant_revoked_or_changed");
	const source = results.find((r) => r.projectId === grant.projectId);
	assert(source?.api);
	const { locations, api } = source;
	return { api, locations: { ...locations, top: distinctSites(locations.ranked).slice(0, 3) } };
}
