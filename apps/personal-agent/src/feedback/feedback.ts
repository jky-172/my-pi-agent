// Record a user's claim against one committed report without updating the report or its subscription.
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import { compile, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { readNotes } from "../agent/context.ts";
import { authorizedReport } from "../analysis/report.ts";
import { subscriptionAnalysisId } from "../analysis/snapshots.ts";
import { load } from "../analysis/store.ts";
import type { ToolPolicy } from "../analysis/task.ts";
import { publicAnalysisId } from "../analysis/trace.ts";
import { readProject } from "../tools/project.ts";
import { AnalysisError } from "../tools/protocol.ts";
import type { Feedback, FeedbackRequest } from "./contracts.ts";

export type Original = NonNullable<Awaited<ReturnType<typeof authorizedReport>>>;
type Entry = FeedbackRequest & Pick<Feedback, "feedbackId" | "reportId" | "createdAt">;
export type RecordSignal = (
	tx: Tx,
	original: Original,
	entry: Pick<Entry, "feedbackId" | "feedbackType" | "createdAt">,
) => Promise<void>;

const request = compile(
	obj({
		requestId: str({ pattern: "^[A-Za-z0-9_-]+$", maxLength: 128 }),
		feedbackType: oneOf([
			"correct",
			"false_positive",
			"false_negative",
			"severity",
			"evidence",
			"explanation",
			"other",
		]),
		userComment: str({ maxLength: 2000 }),
		expectedImpact: opt(oneOf(["affected", "not_found", "uncertain"])),
		expectedNotification: opt(oneOf(["notify", "skip", "review"])),
	}),
);

// As in the inbox, the authenticated owner is the family key. The report already owns all frozen references.
const Corrections = defineDocFamily<{ items: Entry[] }, null>({
	kind: "personal.feedback",
	scope: "session",
	version: 1,
	family: true,
	initial: () => ({ items: [] }),
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
});

export function feedback(harness: Harness, directory: string, policy: ToolPolicy, recordSignal?: RecordSignal) {
	async function submit(ownerId: string, reportId: string, raw: unknown) {
		if (!request.check(raw)) throw new AnalysisError("invalid_input", "invalid_feedback");
		// All accepted fields are scalars. Capture them before queuing a read or commit.
		const input = { ...raw };
		const original = await authorizedReport(harness, directory, policy, ownerId, reportId);
		if (!original) return;
		let entry: Entry;
		try {
			entry = await harness.commit(async (tx) => {
				const { items } = await tx.doc(Corrections, ownerId, null);
				// Opening a new family member stages its initial value. Throw to discard that draft on revocation.
				if (!original.allowed()) throw new AnalysisError("scope_denied", "feedback_denied");
				const prior = items.find((item) => item.requestId === input.requestId);
				if (prior) {
					if (
						prior.reportId !== reportId ||
						prior.feedbackType !== input.feedbackType ||
						prior.userComment !== input.userComment ||
						prior.expectedImpact !== input.expectedImpact ||
						prior.expectedNotification !== input.expectedNotification
					)
						throw new AnalysisError("request_conflict", "feedback_request_conflict");
					return { ...prior };
				}
				const saved = { ...input, reportId, feedbackId: randomUUID(), createdAt: Date.now() };
				await recordSignal?.(tx, original, {
					feedbackId: saved.feedbackId,
					feedbackType: saved.feedbackType,
					createdAt: saved.createdAt,
				});
				if (!original.allowed()) throw new AnalysisError("scope_denied", "feedback_denied");
				items.push(saved);
				return saved;
			}, context);
		} catch (error) {
			if (error instanceof AnalysisError && error.code === "scope_denied") return;
			throw error;
		}
		if (original.allowed()) return view(entry, original, replayStatus(directory, original));
	}

	async function list(ownerId: string, reportId: string) {
		const original = await authorizedReport(harness, directory, policy, ownerId, reportId);
		if (!original) return;
		const corrections = await harness.snapshot(Corrections, ownerId, context);
		if (!original.allowed()) return;
		const entries = corrections?.items.filter((item) => item.reportId === reportId);
		if (!entries?.length) return [];
		const replay = replayStatus(directory, original);
		return entries.map((entry) => view(entry, original, replay));
	}

	async function get(ownerId: string, feedbackId: string) {
		const corrections = await harness.snapshot(Corrections, ownerId, context);
		const entry = corrections?.items.find((item) => item.feedbackId === feedbackId);
		if (!entry) return;
		const original = await authorizedReport(harness, directory, policy, ownerId, entry.reportId);
		if (original?.allowed()) return view(entry, original, replayStatus(directory, original));
	}

	async function redacted(ownerId: string, feedbackId: string) {
		const item = await get(ownerId, feedbackId);
		if (!item) return;
		// Free text can contain secrets. Keep only enumerated answers, versions and a local lookup ID.
		return {
			feedbackId: item.feedbackId,
			status: item.status,
			feedbackType: item.feedbackType,
			originalImpact: item.originalImpact,
			expectedImpact: item.expectedImpact,
			expectedNotification: item.expectedNotification,
			skillVersion: item.skillVersion,
			extractorVersion: item.extractorVersion,
			ruleVersion: item.ruleVersion,
			replay: item.replay,
		};
	}

	return { submit, list, get, redacted };
}

function view(entry: Entry, { report, record }: Original, replay: Feedback["replay"]): Feedback {
	const { projectId, taskId, analysisId, impact, skillVersion, extractorVersion } = report;
	const trigger = record.trigger;
	return {
		feedbackId: entry.feedbackId,
		createdAt: entry.createdAt,
		reportId: entry.reportId,
		feedbackType: entry.feedbackType,
		userComment: entry.userComment,
		expectedImpact: entry.expectedImpact,
		expectedNotification: entry.expectedNotification,
		status: "recorded",
		projectId,
		taskId,
		analysisId: publicAnalysisId(analysisId),
		originalImpact: impact.kind,
		skillVersion,
		extractorVersion,
		...(trigger && {
			subscriptionId: trigger.subscriptionId,
			releaseId: trigger.releaseId,
			ruleVersion: trigger.ruleVersion,
		}),
		replay,
	};
}

// A retry returns the same correction, but the ability to reopen its evidence can change after a restore.
export function replayStatus(directory: string, { input, report, record }: Original): Feedback["replay"] {
	const { evidence, trigger } = record;
	const { taskId, evidenceRefs, releaseSnapshotRefs } = report;
	const range = evidence.find((item) => item.kind === "load_releases")?.value;
	if (
		!range?.releases.length ||
		evidenceRefs.length !== 5 ||
		evidence.length !== evidenceRefs.length ||
		evidence.some((item, i) => evidenceRefs[i] !== `${taskId}/${item.kind}`) ||
		report.skillVersion !== input.skillVersion ||
		report.extractorVersion !== input.extractorVersion ||
		subscriptionAnalysisId.test(input.analysisId) !== !!trigger ||
		releaseSnapshotRefs.length !== range.releases.length ||
		range.releases.some((release, i) => release.snapshotRef !== releaseSnapshotRefs[i]) ||
		(input.maxPages === 0 && releaseSnapshotRefs.some((ref) => !input.releaseSnapshotRefs.includes(ref))) ||
		(trigger &&
			(input.analysisId !== `event_${trigger.subscriptionId}_${trigger.releaseId}` ||
				!range.releases.some((release) => release.releaseId === trigger.releaseId)))
	)
		return "replay_missing";
	try {
		readProject(directory, input);
		readNotes(directory, range);
		// Out-of-range inputs can still affect the original coverage summary.
		for (const ref of input.releaseSnapshotRefs) if (!releaseSnapshotRefs.includes(ref)) load(directory, ref);
		return "complete";
	} catch (error) {
		if (error instanceof AnalysisError) return "replay_missing";
		throw error;
	}
}
