// Offline verification never opens a session, asks for credentials, writes snapshots or invokes a transport.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import semver from "semver";
import { usesLines, verifierFor } from "../../src/agent/candidate-payload.ts";
import { readNotes } from "../../src/agent/context.ts";
import { lineSchema, numberedRelease } from "../../src/agent/line-evidence.ts";
import { archivableReviews, parseReview } from "../../src/agent/release-review.ts";
import {
	type Candidate,
	type ClaimDecision,
	type VerificationContext,
	type VerificationVersion,
	verifyCandidate,
	verifyUsage,
} from "../../src/agent/verification.ts";
import { requireAccess, taskContext } from "../../src/analysis/execution.ts";
import { assessImpact } from "../../src/analysis/impact.ts";
import { verifySnapshots } from "../../src/analysis/snapshots.ts";
import type { GithubRelease } from "../../src/connectors/github-releases.ts";
import { verifyScope } from "../../src/tools/agent-tools.ts";
import {
	classifyTag,
	fetchReleaseRange,
	type ReleaseRange,
	readRelease,
	releaseSnapshot,
	verifyReleaseOrigin,
} from "../../src/tools/fetch-release-range.ts";
import { createUsageSearch } from "../../src/tools/find-symbol-usage.ts";
import { safeRead } from "../../src/tools/project.ts";
import { toolNames, upstreams } from "../../src/tools/protocol.ts";
import { readDependency } from "../../src/tools/read-dependency.ts";
import { checkBinding, type Grant, hash, permissions, projectMode, provenance } from "./projects.ts";
import type { Run } from "./session.ts";
import type { Page } from "./transport.ts";

export async function replay(
	archive: string,
	id: string,
	allowed: Grant[],
	mode: "original" | "compare" | "audit" | "matrix" | "coverage" | "binding" | "disputes" = "original",
) {
	assert.match(id, /^[a-z][a-z0-9-]{0,47}$/);
	const dir = join(archive, projectMode(id), id);
	const sums: Record<string, string> = JSON.parse(safeRead(dir, "checksums.json"));
	for (const name of ["run.json", "events.jsonl"])
		assert.equal(hash(safeRead(dir, name)), sums[name], "digest_mismatch");
	const data: Run = JSON.parse(safeRead(dir, "run.json"));
	const { binding, execution, journal, proposal, range, report, taskId } = data;
	checkBinding(binding, id, allowed);
	const { input } = binding;
	const { agent, packageName, targetVersion, projectSnapshotRef, extractorVersion } = input;
	assert(agent && execution && journal);
	assert.equal(execution.verificationVersion, verifierFor(agent));
	assert.deepEqual(execution.allowedTools, toolNames);
	assert.equal(execution.deadline, execution.createdAt + agent.taskTimeoutMs);
	assert(
		journal.attempts.length <= agent.maxModelAttempts &&
			journal.calls.length + journal.preparation.length <= agent.maxToolCalls,
	);
	const ctx = taskContext(dir, input, permissions(input), execution);
	ctx.deadline = undefined;
	requireAccess(ctx, true);
	verifySnapshots(dir, input, range);
	const refs = new Set([
		projectSnapshotRef,
		...input.releaseSnapshotRefs,
		...(range?.releases.map((r) => r.snapshotRef) ?? []),
	]);
	for (const ref of refs) assert.equal(sums[`snapshots/${ref}.json`], ref);
	assert.equal(Object.keys(sums).length, refs.size + 2);
	assert.deepEqual(provenance(dir, binding), data.info);
	const dep = readDependency({ packageName }, ctx);
	assert(dep.kind === "ok" && data.dependency);
	dep.evidence.collectedAt = data.dependency.evidence.collectedAt;
	assert.deepEqual(dep, data.dependency);
	assert(semver.gt(targetVersion, dep.installedVersion));
	if (!range) {
		assert(!report && data.status === "failed" && journal.stop);
		return { id, status: "record_only", stop: journal.stop };
	}
	assert.equal(range.installedVersion, dep.installedVersion);
	if (input.source === "offline") {
		const result = await fetchReleaseRange({ packageName, targetVersion }, ctx, dep, {
			kind: "offline",
			refs: input.releaseSnapshotRefs,
		});
		assert.deepEqual(result, range);
	} else {
		const events = safeRead(dir, "events.jsonl")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		verifyPages(
			dir,
			range,
			events.filter((e) => e.kind === "page").slice(-range.coverage.pagesFetched),
			input.maxPages,
		);
	}
	const releases = readNotes(dir, range);
	for (const r of range.releases) verifyReleaseOrigin(readRelease(dir, r.snapshotRef));
	verifyScope(input, { ...journal.facts, dependency: dep, range });
	const search = createUsageSearch(ctx);
	const result = await search.getIndex();
	assert(result.kind === "ok");
	assert.deepEqual(data.diagnostic, {
		filesScanned: result.index.filesScanned,
		gaps: result.index.gaps.filter((g) => !g.importPath || g.importPath === packageName),
	});
	const queries = [];
	for (const [i, entry] of journal.facts.queries.entries()) {
		const h = createHash("sha256");
		for (const key of ["packageName", "exportName", "importPath"] as const) {
			const v = entry.query[key];
			if (v) h.update(key).update(String(v.length)).update(":").update(v);
		}
		const digest = h.digest("hex");
		assert(
			journal.calls.some(
				(c) =>
					c.tool === "find_symbol_usage" &&
					c.permission === "allowed" &&
					c.status === "ok" &&
					c.factRef === `queries/${i}` &&
					c.argumentId === digest &&
					(c.source === "executed" || c.source === "reused"),
			),
		);
		const q = await search.findSymbolUsage(entry.query);
		assert(q.kind === "ok");
		q.collectedAt = entry.collectedAt;
		assert.deepEqual(q, entry);
		queries.push(q);
	}
	if (!proposal?.text) {
		assert(!report && data.status === "failed" && journal.stop);
		return { id, status: "record_only", stop: journal.stop };
	}
	assert.equal(hash(proposal.text), proposal.digest);
	assert.deepEqual(journal.facts.range, range);
	assert.deepEqual(journal.facts.dependency, dep);
	assert.equal(journal.attempts.at(-1)?.status, "stop");
	const { parsed, groups, truncated } = parseReview(proposal.text, releases, agent);
	const wire: unknown = JSON.parse(proposal.text);
	let answers: unknown[] = [wire];
	if (agent.promptVersion === "upgrade-5") {
		assert(archivableReviews(wire) && wire.length <= groups.length);
		answers = wire.map((text) => JSON.parse(text));
		// A retry starts a fresh review. Every terminal reply must match the last execution's actual projection.
		const last = journal.attempts.at(-1);
		const submitted = journal.attempts.filter((a) => a.executionId === last?.executionId && a.injected.submission);
		assert.deepEqual(
			submitted.map((a) => a.injected.reviewable),
			groups.slice(0, answers.length).map((g) => g.map((n) => n.ref)),
		);
		assert(submitted.every((a) => a.status === "stop" && a.delivery === "sent"));
	}
	if (parsed.kind === "invalid") {
		assert(!report && data.status === "failed" && journal.stop === parsed.reason);
		// Show the original line behind each failed claim without editing the review or rerunning a weaker verifier.
		const schema = compile(lineSchema);
		const rejected = answers.flatMap((answer, i) => {
			if (!usesLines(agent) || !schema.check(answer)) return [];
			const notes = groups[i].map(numberedRelease);
			return answer.changes.map((c) => {
				const note = notes.find((n) => n.ref === c.evidenceRef);
				return {
					...c,
					version: note?.version,
					truncated: note?.truncated,
					quote: note?.lines.find(([line]) => line === c.line)?.[1],
				};
			});
		});
		return {
			id,
			status: "rejected",
			stop: parsed.reason,
			installedVersion: dep.installedVersion,
			releaseCount: releases.length,
			truncated: groups
				.flat()
				.filter((r) => r.truncated)
				.map((r) => r.ref),
			rejected,
			queries,
			report: null,
		};
	}
	assert(report && data.status === "completed");
	const installedVersion = dep.installedVersion;
	const verification = {
		extractorVersion,
		packageName,
		installedVersion,
		targetVersion,
		repository: range.repository,
		releases,
		queries,
	};
	const original = evaluate(parsed.value, verification, range, truncated, execution.verificationVersion);
	const { changes, usage, issues, coverage, independent, impact } = original;
	assert.deepEqual(journal.issues, issues);
	assert.deepEqual(journal.coverage, coverage);
	const recomputed = {
		ownerId: input.ownerId,
		analysisId: id,
		taskId,
		reportId: `report-${taskId}`,
		impact,
		evidenceRefs: ["read_dependency", "load_releases", "extract_changes", "find_usage", "assess_impact"].map(
			(k) => `${taskId}/${k}`,
		),
		skillVersion: input.skillVersion,
		projectId: input.projectId,
		packageName,
		installedVersion,
		targetVersion,
		projectSnapshotRef,
		releaseSnapshotRefs: range.releases.map((r) => r.snapshotRef),
		extractorVersion,
		analysis: {
			provider: agent.provider,
			modelId: agent.modelId,
			promptVersion: agent.promptVersion,
			range: `(${installedVersion}, ${targetVersion}]`,
			issues,
			attempts: journal.attempts.length,
			toolCalls: journal.preparation.length + journal.calls.length,
			programToolCalls: journal.preparation.length,
			modelToolCalls: journal.calls.length,
			releases: range.releases,
			releaseCoverage: range.coverage,
			candidateCoverage: coverage,
			changes,
			changeSource: changes.length ? (independent ? "independent_symbols" : "verified_candidate") : "none",
			locations: usage.imports,
			scans: queries.map((q) => q.coverage),
			advice:
				impact.kind === "affected"
					? "升级前核对上游迁移说明，确认替代入口，再修改列出的导入。"
					: impact.kind === "not_found"
						? "已扫描的静态命名导入未命中，升级前仍需运行项目测试。"
						: "证据不足，请核对上游变更、发布覆盖和项目导入后再决定。",
		},
	};
	assert.deepEqual(recomputed, report, "semantic_mismatch");
	if (mode !== "original" && mode !== "compare") {
		assert.equal(original.decisions.length, parsed.value.changes.length);
		const findings = parsed.value.changes.map((claim, i) => {
			const note = releases.find((r) => r.ref === claim.evidenceRef);
			assert(note?.release.rawBody);
			const lines = note.release.rawBody.split(/\r\n?|\n/);
			const line = lines.indexOf(claim.evidenceSnippet) + 1;
			assert(line > 0 && line === lines.lastIndexOf(claim.evidenceSnippet) + 1, "ambiguous_release_line");
			return {
				...claim,
				line,
				version: note.version,
				snapshotRef: note.snapshotRef,
				decision: original.decisions[i],
			};
		});
		if (mode !== "audit") {
			const run = (v: VerificationVersion) => evaluate(parsed.value, verification, range, truncated, v);
			const arms = { c8: run("clauses-8"), c9: run("clauses-9"), c10: run("clauses-10") };
			for (const arm of Object.values(arms)) assert.equal(arm.decisions.length, findings.length);
			const control = (version: VerificationVersion) =>
				evaluate(
					{ reviewed: parsed.value.reviewed, changes: [], locations: [] },
					verification,
					range,
					truncated,
					version,
				);
			const revision = mode === "disputes" ? "clauses-13" : mode === "binding" ? "clauses-12" : "clauses-11";
			return {
				id,
				status: "matched",
				findings,
				revised: mode === "matrix" ? undefined : { arm: run(revision), empty: control(revision) },
				matrix: {
					version: execution.verificationVersion,
					proposal: proposal.digest,
					projectSnapshotRef,
					model: agent.modelId,
					prompt: agent.promptVersion,
					toolLimit: agent.maxToolCalls,
					queryResults: queries.map((q) => ({ query: q.query, hits: q.matches.length })),
					installedVersion,
					targetVersion,
					packageName,
					repository: range.repository,
					notes: releases.map(
						({ ref, version, release: { releaseId, tagName, releaseUrl, publishedAt, rawBody } }) => ({
							ref,
							version,
							releaseId,
							tagName,
							releaseUrl,
							publishedAt,
							bodySha256: hash(rawBody ?? ""),
						}),
					),
					arms,
					empty: control("clauses-10"),
				},
			};
		}
		return { id, status: "matched", findings };
	}
	// Compare only after every archived field matches under the originally bound verifier.
	if (mode === "compare") {
		assert.equal(execution.verificationVersion, "clauses-8");
		const revised = evaluate(parsed.value, verification, range, truncated, "clauses-9");
		assert.equal(original.decisions.length, parsed.value.changes.length);
		assert.equal(revised.decisions.length, parsed.value.changes.length);
		const claims = parsed.value.changes.map((claim, i) => {
			const note = releases.find((r) => r.ref === claim.evidenceRef);
			assert(note?.release.rawBody);
			const line = note.release.rawBody.split(/\r\n?|\n/).indexOf(claim.evidenceSnippet) + 1;
			assert(line > 0);
			return {
				...claim,
				line,
				version: note.version,
				snapshotRef: note.snapshotRef,
				before: original.decisions[i],
				after: revised.decisions[i],
			};
		});
		return {
			id,
			status: "compared",
			originalReplay: "matched",
			proposalDigest: proposal.digest,
			projectSnapshotRef,
			claims,
			before: original,
			after: revised,
		};
	}
	return {
		id,
		status: "matched",
		installedVersion,
		releaseCount: range.releases.length,
		changes,
		locations: usage.imports,
		issues,
		impact,
	};
}

function evaluate(
	candidate: Candidate,
	verification: VerificationContext,
	range: ReleaseRange,
	truncated: boolean,
	version: VerificationVersion,
) {
	const decisions: ClaimDecision[] = [];
	const checked = verifyCandidate(candidate, verification, version, decisions);
	const independent = checked.independentSymbols.length > 0;
	const changes = independent ? checked.independentSymbols : checked.changes;
	const usage = independent ? verifyUsage(candidate, changes, verification, checked.issues) : checked.usage;
	if (independent) checked.issues.push("independent_symbol_evidence");
	const issues = [...new Set(checked.issues)];
	if (truncated) {
		issues.push("release_context_truncated");
		checked.coverage.outcome = "uncovered";
	}
	let impact = assessImpact(changes, usage, range);
	if (issues[0] && (impact.kind !== "uncertain" || impact.evidenceLevel !== "symbol_only"))
		impact = { kind: "uncertain", impactLevel: "unknown", evidenceLevel: "insufficient", reason: issues[0] };
	return { version, decisions, independent, changes, usage, issues, coverage: checked.coverage, impact };
}

// A real GitHub traversal has different coverage semantics from an offline list of refs.
function verifyPages(dir: string, range: ReleaseRange, pages: Page[], maxPages: number) {
	const { repository, packageName, installedVersion, targetVersion, coverage } = range;
	const registration = upstreams.find((u) => u.packageName === packageName);
	assert(registration && registration.repository === repository && pages.length > 0 && pages.length <= maxPages);
	const unique = new Map<number, GithubRelease>();
	for (const [i, p] of pages.entries()) {
		assert.equal(p.url, `https://api.github.com/repos/${repository}/releases?per_page=100&page=${i + 1}`);
		assert(p.status === 200 && p.items.length <= 100);
		assert.match(p.sha256, /^[a-f0-9]{64}$/);
		if (i + 1 < pages.length) assert(p.next);
		for (const item of p.items) {
			if (unique.has(item.id)) assert.deepEqual(item, unique.get(item.id));
			unique.set(item.id, item);
		}
	}
	const skipped = { draft: 0, prerelease: 0, otherPackage: 0, invalidTag: 0, outside: 0 };
	const gaps = new Set<string>();
	let requests = pages.length;
	if (pages.at(-1)?.next) {
		if (pages.length === maxPages) gaps.add("page_limit");
		else {
			assert(["network_error", "invalid_response", "http_error", "rate_limited"].includes(coverage.gaps[0]));
			gaps.add(coverage.gaps[0]);
			requests++;
		}
	}
	const selected = [];
	for (const item of unique.values()) {
		if (item.draft || !item.published_at) {
			skipped.draft++;
			continue;
		}
		if (item.prerelease) {
			skipped.prerelease++;
			continue;
		}
		const tag = classifyTag(item.tag_name, registration);
		if (tag.kind !== "stable") {
			skipped[tag.kind]++;
			if (tag.kind === "invalidTag") gaps.add("unrecognized_tag");
			continue;
		}
		if (!semver.gt(tag.version, installedVersion) || semver.gt(tag.version, targetVersion)) {
			skipped.outside++;
			continue;
		}
		const saved = range.releases.find((r) => r.releaseId === item.id);
		assert(saved);
		assert.deepEqual(readRelease(dir, saved.snapshotRef), releaseSnapshot(item, registration, saved.collectedAt));
		selected.push({ ...saved, version: tag.version, tagName: item.tag_name, releaseUrl: item.html_url, repository });
		if (!item.body?.trim()) gaps.add("empty_release_body");
	}
	selected.sort((a, b) => semver.compare(a.version, b.version) || a.releaseId - b.releaseId);
	assert.deepEqual(selected, range.releases);
	if (!selected.length) gaps.add("no_release_evidence");
	if (!selected.some((s) => s.version === targetVersion)) gaps.add("missing_target");
	assert.deepEqual(coverage, {
		...coverage,
		requests,
		source: "github",
		pagesFetched: pages.length,
		status: gaps.size ? "incomplete" : "complete",
		gaps: [...gaps],
		versionHistory: "unverified",
		records: unique.size,
		skipped,
	});
}
