// Offline model adapters. Validate a shared upstream reply once, then bind IDs and public logs at the host.
import assert from "node:assert/strict";
import type { ReviewInput } from "../../../src/agent/location-review.ts";
import { parseCandidate, type VerificationContext, verifyCandidate } from "../../../src/agent/verification.ts";
import { type ImportIndex, indexFile } from "../../../src/analysis/import-index.ts";
import { digest, notes } from "./cases.ts";
import { direct } from "./diagnostics.ts";
import { selectIds } from "./protocol.ts";
import type { StaticCase } from "./static.ts";

export function sharedProposal(item: StaticCase, text: string) {
	const checked = parseCandidate(text);
	assert(checked.kind === "ok", "invalid_proposal");
	const { info, task } = item;
	const { packageName, upstream, from, to, cutoff, sourceDigest } = info;
	const index: ImportIndex = { filesScanned: 0, filesSkipped: 0, gaps: [], collectedAt: cutoff, imports: [] };
	for (const { file, source } of task.files)
		if (/\.[cm]?tsx?$/.test(file)) indexFile(file, source, sourceDigest, index);
	const context: VerificationContext = {
		packageName,
		installedVersion: from,
		targetVersion: to,
		repository: upstream,
		releases: notes(task).map((r, i) => ({
			ref: `r${i + 1}`,
			snapshotRef: digest(r),
			version: r.version,
			release: {
				releaseId: r.id,
				repository: upstream,
				releaseUrl: r.url,
				tagName: r.url.slice(r.url.lastIndexOf("/") + 1),
				publishedAt: r.published,
				collectedAt: cutoff,
				rawBody: r.body,
			},
		})),
		queries: [...new Set(checked.value.changes.flatMap((c) => (c.exportName ? [c.exportName] : [])))].map(
			(exportName) => {
				const gaps = index.gaps
					.filter(
						(g) => !g.importPath || g.importPath === packageName || g.importPath.startsWith(`${packageName}/`),
					)
					.map((g) => g.reason);
				return {
					kind: "ok",
					query: { packageName, exportName },
					matches: index.imports.filter((i) => i.packageName === packageName && i.exportName === exportName),
					projectSnapshotRef: sourceDigest,
					collectedAt: cutoff,
					coverage: {
						status: gaps.length ? "incomplete" : "complete",
						gaps,
						filesScanned: index.filesScanned,
						filesSkipped: index.filesSkipped,
					},
				};
			},
		),
	};
	const result = verifyCandidate(checked.value, context, "clauses-9");
	return {
		caseId: info.caseId,
		source: sourceDigest,
		notes: item.evidence.releases,
		proposal: digest(checked.value),
		result,
	};
}

export function reviewInput(item: StaticCase, proposal: ReturnType<typeof sharedProposal>): ReviewInput {
	const { info, details } = item;
	assert(
		proposal.caseId === info.caseId &&
			proposal.source === info.sourceDigest &&
			proposal.notes === item.evidence.releases,
		"proposal_scope",
	);
	const { caseId, packageName, sourceDigest, from, to } = info;
	const changes: ReviewInput["changes"] = details.api.flatMap((a) =>
		a.changes.map((c) => ({ ...c, entry: a.entry, mode: a.mode })),
	);
	for (const c of proposal.result.changes) {
		if (c.evidenceLevel === "insufficient") continue;
		changes.push({
			mode: "release",
			entry: c.evidenceLevel === "path_verified" ? c.importPath : "",
			kind: c.changeType,
			exportName: c.exportName,
		});
	}
	return {
		locked: from,
		target: to,
		changes,
		pool: {
			ranked: details.ranked,
			gaps: details.gaps,
			snapshot: sourceDigest,
			projectId: caseId,
			parent: sourceDigest,
			packageName,
		},
	};
}

export function verifyExplanation(
	item: StaticCase,
	logs: Parameters<typeof direct>[0],
	expectedLog: string,
	answer: {
		caseId: string;
		from: string;
		to: string;
		log: string;
		ids: string[];
		file: string;
		line: number;
		signature: string;
	},
) {
	const { caseId, from, to } = item.info;
	assert(caseId === answer.caseId && from === answer.from && to === answer.to, "wrong_upgrade");
	assert(answer.log === expectedLog && digest(logs) === expectedLog, "log_mismatch");
	const diagnosis = direct(logs, item.task.plan.sources);
	const sites = selectIds(answer.ids, item.details.ranked);
	const i = diagnosis.sites.findIndex((s) => s.file === answer.file && s.line === answer.line);
	assert(
		i >= 0 && diagnosis.decision === "regression" && diagnosis.signatures[i] === answer.signature,
		"unsupported_diagnosis",
	);
	assert(
		sites.some((s) => s?.file === answer.file && s.line === answer.line),
		"unrelated_binding",
	);
	return diagnosis.sites[i];
}
