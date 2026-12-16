// Browser-facing corrections carry no authorization data or raw snapshot references.
export type FeedbackRequest = {
	requestId: string;
	feedbackType: "correct" | "false_positive" | "false_negative" | "severity" | "evidence" | "explanation" | "other";
	userComment: string;
	expectedImpact?: "affected" | "not_found" | "uncertain";
	expectedNotification?: "notify" | "skip" | "review";
};

export type Feedback = Omit<FeedbackRequest, "requestId"> & {
	feedbackId: string;
	status: "recorded";
	createdAt: number;
	projectId: string;
	taskId: number;
	analysisId: string;
	reportId: string;
	originalImpact: NonNullable<FeedbackRequest["expectedImpact"]>;
	skillVersion: string;
	extractorVersion: string;
	subscriptionId?: string;
	releaseId?: number;
	ruleVersion?: number;
	replay: "complete" | "replay_missing";
};
