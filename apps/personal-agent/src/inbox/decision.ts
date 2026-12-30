// A report covers the upgrade range. A notification can only cite a matching change in the triggering release.
import { defineDocFamily } from "@earendil-works/pi-durable";
import type { Usage } from "../analysis/impact.ts";
import type { NamedImport } from "../analysis/import-index.ts";
import type { AnalysisReport } from "../analysis/task.ts";
import { type Change, evidenceText } from "../extraction.ts";
import type { Trigger } from "../subscriptions/subscription.ts";
import type { ReleaseRange } from "../tools/fetch-release-range.ts";
import type { ProjectScope } from "../tools/protocol.ts";

type Matched = { kind: "notify"; reason: "rule_matched"; notificationId: string };
type Review = { kind: "review"; reason: string };
type Skip = { kind: "skip"; reason: "no_matching_import" | "rule_not_matched" | "historical_change" };
export type Decision = Matched | Review | Skip;

type Reference = Trigger &
	Pick<
		AnalysisReport,
		"ownerId" | "projectId" | "packageName" | "targetVersion" | "skillVersion" | "analysisId" | "taskId" | "reportId"
	> & {
		createdAt: number;
	};
export type Notification = Reference &
	Matched & {
		impactLevel: "high";
		changeType: "breaking" | "removal";
		location: NamedImport;
		evidenceSnippet: string;
		releaseUrl: string;
		read: boolean;
	};
export type Pending = Reference & Review & { releaseUrl?: string; evidenceSnippet?: string };
export type InboxEntry = {
	scope: ProjectScope;
	usesQueries: boolean;
	item: Notification | Pending | (Reference & Skip);
};

// A per-owner index includes skipped reports so history can be read without scanning other users' tasks.
export const Inbox = defineDocFamily<{ items: InboxEntry[] }, null>({
	kind: "personal.subscription-inbox",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ items: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

export function decide(
	trigger: Trigger,
	report: AnalysisReport,
	range: ReleaseRange,
	changes: Change[],
	usage: Usage,
): InboxEntry["item"] {
	const { ownerId, projectId, packageName, targetVersion, skillVersion, analysisId, taskId, reportId, impact } =
		report;
	const reference = {
		...trigger,
		ownerId,
		projectId,
		packageName,
		targetVersion,
		skillVersion,
		analysisId,
		taskId,
		reportId,
		createdAt: Date.now(),
	};
	const release = range.releases.find((r) => r.releaseId === trigger.releaseId && r.version === targetVersion);
	if (!release) return { ...reference, kind: "review", reason: "missing_trigger_release" };
	const { releaseUrl } = release;
	if (impact.kind === "uncertain") {
		// A gap earlier in the range is not a quote from this release.
		const uncertain = changes.find((c) => c.releaseId === trigger.releaseId && c.evidenceLevel !== "path_verified");
		return {
			...reference,
			kind: "review",
			reason: impact.reason,
			releaseUrl,
			...(uncertain && { evidenceSnippet: evidenceText(uncertain) }),
		};
	}
	if (impact.kind === "not_found") return { ...reference, kind: "skip", reason: impact.reason };

	// assessImpact returns the first hit anywhere in the range. A later hit may satisfy a different rule.
	let matched = false;
	for (const change of changes) {
		if (change.releaseId !== trigger.releaseId || change.evidenceLevel !== "path_verified") continue;
		const { changeType, evidenceSnippet, importPath, exportName } = change;
		const location = usage.imports.find((item) => item.importPath === importPath && item.exportName === exportName);
		if (!location) continue;
		if (changeType !== "removal" && changeType !== "breaking")
			return { ...reference, kind: "review", reason: "unsupported_change", releaseUrl };
		matched = true;
		// Confirmed removals and breaking changes are always high, meeting every supported minimum.
		if (!trigger.rule.changeTypes.includes(changeType)) continue;
		return {
			...reference,
			kind: "notify",
			reason: "rule_matched",
			notificationId: `notification-${taskId}`,
			impactLevel: impact.impactLevel,
			changeType,
			location,
			evidenceSnippet,
			releaseUrl,
			read: false,
		};
	}
	return { ...reference, kind: "skip", reason: matched ? "rule_not_matched" : "historical_change" };
}
