// Share a single upstream submission across arms. R can use only the exact same complete releases.
import assert from "node:assert/strict";
import { analysisPrompt } from "../../../src/agent/context.ts";
import { numberedRelease, parseLines, requireBatchLines } from "../../../src/agent/line-evidence.ts";
import { reviewBatches } from "../../../src/agent/release-review.ts";
import { digest, notes } from "../week3/cases.ts";
import { sharedProposal } from "../week3/model.ts";
import type { Site } from "../week3/score.ts";
import type { StaticCase } from "../week3/static.ts";
import type { Request } from "./transport.ts";

type Proposal = {
	checked: ReturnType<typeof sharedProposal> | null;
	refs: string[];
	omitted: number;
	sites: Site[];
	ruleSites: Site[];
	reason: string | null;
};

/** Reproduce the upgrade-5 line submission without sending a tool transcript or downstream evidence. */
export function proposalRequest(c: StaticCase): Request | null {
	const { batch } = windowFor(c);
	if (!batch) return null;
	const { packageName, to, from } = c.info;
	// Same terminal projection as buildContext("line-submit"). No synthetic tool journal is required.
	const instruction =
		"终答轮。只根据 releases 的上游原文逐项提取，返回 JSON。禁止调用工具。" +
		"只审阅本批完整原文。reviewed 和 changes[].evidenceRef 仅允许使用本批 reviewable 内的 ref。完整读过才可列入 reviewed，每个最多一次。不得引用未读、截断、缺失或其他批次的发布。";
	const evidence = {
		packageName,
		targetVersion: to,
		installedVersion: from,
		coverage: "incomplete",
		reviewable: batch.refs,
		releases: batch.releases.map(numberedRelease),
		omitted: batch.omitted,
		queries: 0,
	};
	return {
		system: analysisPrompt("upgrade-5", "lines", "clauses-9"),
		prompt: `${instruction}\n${JSON.stringify(evidence)}`,
		schema: requireBatchLines({}, batch.refs).response_format,
	};
}

function windowFor(c: StaticCase) {
	const registry = notes(c.task);
	assert.equal(digest(registry), c.evidence.releases, "release_scope");
	const all = registry.map((r, i) => ({
		ref: `r${i + 1}`,
		snapshotRef: digest(r),
		version: r.version,
		release: {
			releaseId: r.id,
			repository: c.info.upstream,
			releaseUrl: r.url,
			tagName: r.url.slice(r.url.lastIndexOf("/") + 1),
			publishedAt: r.published,
			collectedAt: c.info.cutoff,
			rawBody: r.body,
		},
	}));
	return { batch: reviewBatches(all, 1)[0], total: all.length };
}

/** Resolve physical citations inside the window before checking claims against the entire release range. */
export function proposalResult(c: StaticCase, text: string | null): Proposal {
	const { batch, total } = windowFor(c);
	const window = {
		refs: batch?.refs ?? [],
		omitted: batch?.omitted ?? total,
		ruleSites: ruleRanking(c, new Set(batch?.releases.map((r) => r.releaseId))),
	};
	const failed = (reason: string): Proposal => ({ ...window, checked: null, sites: [], reason });
	if (!batch) return failed("no_release_evidence");
	if (text === null) return failed("missing_response");
	const parsed = parseLines(text, batch.releases);
	if (parsed.kind === "invalid") return failed(parsed.reason);
	const candidate = JSON.stringify(parsed.value);
	if (Buffer.byteLength(candidate) > 32768) return failed("output_too_long");
	const checked = sharedProposal(c, candidate);
	// verifyUsage derives these imports exclusively from accepted proposals, never independentSymbols.
	const sites = checked.result.usage.imports.map(
		({ file, line, column, importPath, exportName }): Site => ({
			kind: "import",
			file,
			line,
			column,
			entry: importPath,
			exportName,
			members: [],
		}),
	);
	return { ...window, checked, sites, reason: null };
}

function ruleRanking(c: StaticCase, visible: Set<number>): Site[] {
	const { ranked, mentions } = c.details;
	const boost = new Set(mentions.flatMap((m) => (visible.has(m.release) ? m.ids : [])));
	const tier = (s: (typeof ranked)[number]) => (s.risk ? 0 : boost.has(s.id) ? 1 : 2);
	const baseline = c.rows.find((row) => row.group === "B");
	assert(baseline, "missing_baseline");
	return [
		...ranked
			.toSorted((a, b) => tier(a) - tier(b))
			.map(({ kind, file, line, column, entry, exportName, members }) => ({
				kind,
				file,
				line,
				column,
				entry,
				exportName,
				members,
			})),
		...baseline.sites.filter((s) => s.kind === "config"),
	];
}
