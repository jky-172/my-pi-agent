// The read-only projection has no owner, snapshot paths, source text or user comments.
import type { FeedbackRequest } from "../feedback/contracts.ts";

export type Exclusion = "disabled" | "revoked" | "expired" | "source_unavailable" | "replay_missing";
export type Reason =
	| Exclusion
	| "no_applicable_action"
	| "cancelled"
	| "no_independent_labels"
	| "incomplete_snapshot"
	| "seal_drift";
export type Observation = {
	action: "commonJsCalls" | "releaseOrder";
	replayed: number;
	supporting: number;
	opposing: number;
	addedCalls: number;
	reordered: number;
};
export type ImprovementRecords = {
	policies: PolicyReview;
	enabled: boolean;
	revision: number;
	batchSize: number;
	signals: {
		id: string;
		status: Exclusion | "available";
		createdAt: number;
		expiresAt: number;
		reportId?: string;
		feedbackType?: FeedbackRequest["feedbackType"];
		gap?: "require" | "none";
		skillVersion?: string;
		extractorVersion?: string;
		ruleVersion?: number | null;
	}[];
	batches: {
		taskId: number;
		createdAt: number;
		settledAt?: number;
		status: "queued" | "sealed" | "settled";
		optimizer: "M0";
		parent: "P0";
		signalCount: number;
		signalIds: string[];
		modelRequests: 0;
		externalRuns: 0;
		microCny: 0;
		reason?: Reason;
		trials: (Observation & { candidate: string })[];
	}[];
};

export type PolicyReview = {
	revision: number;
	live: "P0";
	offline: string;
	shadow: string | null;
	approved: string | null;
	rehearsal: string;
	versions: {
		version: string;
		mode: "drill" | "independent";
		action?: Observation["action"];
		taskId: number;
		status:
			| "locked"
			| "validated"
			| "observed"
			| "approved"
			| "confirmed_drill"
			| "rejected"
			| "rolled_back"
			| "isolated";
		parentRevision: number;
		pendingReconciliation?: true;
		approvalRequest?: string;
		comparison?: {
			baselineCalls: number;
			candidateCalls: number;
			top3Changed: boolean;
			modelRequests: 0;
			externalRuns: 0;
			microCny: 0;
		};
	}[];
	events: { revision: number; version: string; at: number; reason: string }[];
};
