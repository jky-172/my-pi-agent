// Bridge the transient Agent loop and the existing five pieces of task evidence.
import { type AgentCheckpoint, type AgentJournal, newJournal, runAnalysisAgent } from "../agent/analysis-agent.ts";
import { readNotes } from "../agent/context.ts";
import { parseReview } from "../agent/release-review.ts";
import { verifyCandidate, verifyUsage } from "../agent/verification.ts";
import { verifyScope } from "../tools/agent-tools.ts";
import type { ReleaseSource } from "../tools/fetch-release-range.ts";
import { AnalysisError, type ToolContext } from "../tools/protocol.ts";
import { requireAccess } from "./execution.ts";
import { type AnalysisInput, verifySnapshots } from "./snapshots.ts";
import type { AnalysisRecord, Evidence, ToolPolicy } from "./task.ts";

export function releaseSource(input: AnalysisInput, policy: ToolPolicy): ReleaseSource {
	if (input.source === "offline") return { kind: "offline", refs: input.releaseSnapshotRefs };
	if (input.maxPages === 0) return { kind: "offline", origin: "github", refs: input.releaseSnapshotRefs };
	if (!policy.githubRequest) throw new AnalysisError("scope_denied", "Network access denied");
	return { kind: "github", request: policy.githubRequest, maxPages: input.maxPages };
}

export async function analyzePhase(
	input: AnalysisInput,
	context: ToolContext,
	record: AnalysisRecord,
	policy: ToolPolicy,
	save: (journal: AgentJournal, point: AgentCheckpoint) => Promise<void>,
	executionId: string,
) {
	const config = input.agent;
	if (!config || !policy.resolveModel) throw new AnalysisError("scope_denied", "model_not_authorized");
	const journal = record.journal ? structuredClone(record.journal) : newJournal(context);
	const { facts } = journal;
	for (const entry of record.evidence) {
		if (entry.kind === "read_dependency") facts.dependency = entry.value;
		if (entry.kind === "load_releases") facts.range = entry.value;
	}
	verifyScope(input, facts);
	if (input.maxPages === 0 && facts.range?.releases.some((r) => !input.releaseSnapshotRefs.includes(r.snapshotRef)))
		throw new AnalysisError("scope_denied", "release_snapshot_mismatch");
	verifySnapshots(context.directory, input, facts.range);
	if (journal.stop) throw new AnalysisError("unavailable", journal.stop);
	let runtime: ReturnType<NonNullable<ToolPolicy["resolveModel"]>>;
	try {
		runtime = policy.resolveModel(config, input);
	} catch (error) {
		if (error instanceof AnalysisError) throw error;
		throw new AnalysisError("unavailable", "model_error");
	}
	// Once the upstream response is committed, a restart requires no live transport.
	const source: ReleaseSource = facts.range
		? { kind: "offline", refs: facts.range.releases.map((r) => r.snapshotRef) }
		: releaseSource(input, policy);
	const text = await runAnalysisAgent({
		executionId,
		config,
		context,
		journal,
		runtime,
		source,
		persist: (point) => save(journal, point),
	});
	if (!text) {
		const reason = journal.stop ?? "empty_response";
		throw new AnalysisError(reason === "scope_denied" || reason === "timeout" ? reason : "unavailable", reason);
	}
	requireAccess(context, !!facts.queries.length);
	const { dependency, range, queries } = facts;
	const releases = range ? readNotes(context.directory, range) : [];
	const { parsed, truncated } = parseReview(text, releases, config);
	// Raw proposals are only exposed to the opt-in public fixture experiment, never a trusted record.
	try {
		policy.observeCandidate?.(text);
	} catch {
		/* Diagnostic sinks have no vote in validation. */
	}
	if (parsed.kind === "invalid") {
		journal.stop = parsed.reason;
		await save(journal, "validation_failed");
		throw new AnalysisError("invalid_input", parsed.reason);
	}
	if (!dependency || !range) {
		journal.stop = dependency ? "missing_release_evidence" : "missing_dependency_evidence";
		await save(journal, "validation_failed");
		throw new AnalysisError("evidence_missing", journal.stop);
	}
	requireAccess(context, !!queries.length);
	const verification = {
		extractorVersion: input.extractorVersion,
		packageName: input.packageName,
		installedVersion: dependency.installedVersion,
		targetVersion: input.targetVersion,
		repository: range.repository,
		releases,
		queries,
	};
	// A task saved before verification was versioned must keep its original evidence policy on recovery.
	const checked = verifyCandidate(parsed.value, verification, record.execution?.verificationVersion ?? "clauses-1");
	const fallback = checked.independentSymbols.length > 0;
	const changes = fallback ? checked.independentSymbols : checked.changes;
	const usage = fallback ? verifyUsage(parsed.value, changes, verification, checked.issues) : checked.usage;
	if (fallback) checked.issues.push("independent_symbol_evidence");
	journal.issues = [...new Set(checked.issues)];
	journal.coverage = checked.coverage;
	if (truncated) {
		journal.issues.push("release_context_truncated");
		journal.coverage.outcome = "uncovered";
	}
	const evidence: Evidence[] = [
		{ kind: "read_dependency", value: dependency },
		{ kind: "load_releases", value: range },
		{ kind: "extract_changes", value: changes },
		{ kind: "find_usage", value: usage },
	];
	return { kind: "verified" as const, journal, evidence };
}
