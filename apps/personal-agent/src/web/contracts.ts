// Browser-visible fields only. No runtime, model settings, snapshot keys or server identity.
import type { FeedbackRequest } from "../feedback/contracts.ts";

export type { Feedback, FeedbackRequest } from "../feedback/contracts.ts";
export type { Report, TaskSummary, TaskTrace } from "./task-contracts.ts";

export const workbenchSessionHeader = "x-workbench-session";

export type Project = { projectId: string; name: string; packageName: string; versions: string[] };

export type Rule = {
	minimumImpact: "high" | "medium" | "low";
	changeTypes: ("breaking" | "removal")[];
};

type Subject = { projectId: string; packageName: string };
type Config = Subject & {
	status: "active" | "paused" | "cancelled";
	installedVersion: string;
	intervalMs: number;
	rule: Rule;
	ruleVersion: number;
};

export type Subscription = Config & {
	subscriptionId: string;
	revision: number;
	lastCheckAt?: number;
	nextCheckAt?: number;
	lastError?: string;
	attempts: number;
};

export type ProposalRequest =
	| ({ kind: "create"; rule: Rule } & Subject)
	| { kind: "update"; subscriptionId: string; rule: Rule }
	| { kind: "pause" | "cancel"; subscriptionId: string }
	| { kind: "resume"; subscriptionId: string; mode: "catchUp" | "skip" }
	| ({ kind: "terminate" } & Subject);

export type Proposal =
	| {
			operationId: string;
			kind: "create" | "update" | "pause" | "resume" | "cancel";
			before: Config | null;
			after: Config;
			mode?: "catchUp" | "skip";
	  }
	| ({ operationId: string; kind: "terminate" } & Subject);

export type ChatRequest = {
	requestId: string;
	projectId: string;
	message: string;
	packageName?: string;
	targetVersion?: string;
	reportId?: string;
};

export type ChatReply =
	| { kind: "task"; taskId: number; packageName: string; targetVersion: string }
	| {
			kind: "clarify";
			question: string;
			packageName?: string;
			targetVersion?: string;
			intent: "analysis" | "subscription";
	  }
	| { kind: "unsupported"; message: string }
	| { kind: "proposal"; proposal: Proposal }
	| { kind: "resume"; subscriptionId: string }
	| { kind: "temporary"; reportId?: string }
	| { kind: "feedback"; reportId?: string; feedbackType: FeedbackRequest["feedbackType"]; preference?: string };

type Entry = Subject & {
	taskId: number;
	reportId: string;
	targetVersion: string;
	createdAt: number;
	reason: string;
	ruleVersion: number;
};
export type Notification = Entry & {
	notificationId: string;
	read: boolean;
	impactLevel: "high";
	changeType: "removal" | "breaking";
	file: string;
	line: number;
};
export type Pending = Entry & { evidenceSnippet?: string };
