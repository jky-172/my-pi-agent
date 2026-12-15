// Browser contracts for committed tasks, reports and optional observations. Timestamps are Unix milliseconds unless ISO strings.
export type Impact = "affected" | "not_found" | "uncertain";

type Status =
	| "pending"
	| "running"
	| "waiting"
	| "sleeping"
	| "completing"
	| "completed"
	| "failed"
	| "aborted"
	| "orphaned"
	| "faulted";

type Decision = { kind: "notify" | "review" | "skip"; reason: string; notificationId?: string };

export type TaskSummary = {
	taskId: number;
	projectId: string;
	packageName: string;
	targetVersion: string;
	installedVersion?: string;
	status: Status;
	terminal: boolean;
	createdAt: number;
	endedAt?: number;
	checkpoint?: string;
	provider: string;
	reportId?: string;
	impact?: Impact;
	reason?: string;
	subscriptionId?: string;
	releaseId?: number;
	ruleVersion?: number;
	decision?: Decision;
};

export type ReleaseEvidence = {
	releaseId: number;
	version: string;
	tagName: string;
	releaseUrl?: string;
	excerpt?: string;
	changes: {
		evidenceLevel: "path_verified" | "symbol_only" | "insufficient";
		evidenceSnippet: string;
		changeType: string;
		line: number;
		exportName?: string;
		importPath?: string;
	}[];
};

export type ImportEvidence = {
	kind: "match" | "candidate" | "different_path";
	file: string;
	line: number;
	column: number;
	importPath: string;
	exportName: string;
	localName: string;
	snippet?: string;
};

export type Report = {
	reportId: string;
	taskId: number;
	projectId: string;
	packageName: string;
	installedVersion: string;
	targetVersion: string;
	endedAt?: number;
	impact: Impact;
	impactLevel: "high" | "none" | "unknown";
	reason: string;
	advice?: string;
	skillVersion: string;
	extractorVersion: string;
	subscriptionId?: string;
	releaseId?: number;
	ruleVersion?: number;
	rule?: { minimumImpact: "high" | "medium" | "low"; changeTypes: ("breaking" | "removal")[] };
	decision?: Decision;
	releases: ReleaseEvidence[];
	locations: ImportEvidence[];
	coverage: {
		releases?: "complete" | "incomplete";
		scan?: "complete" | "incomplete";
		candidates?: { outcome: string; reviewed: number; missing: number; omitted: number };
		gaps: string[];
	};
};

export type TaskTrace = {
	taskId: number;
	traceId: string;
	analysisId: string;
	skillVersion: string;
	extractorVersion: string;
	promptVersion?: string;
	provider: string;
	recoveries: number | null;
	observation: "unavailable" | "no_spans" | "recorded";
	phases: { phase: string; startedAt: string; durationMs: number; outcome: string; next?: string }[];
	observedRuleTools: number | null;
	budget?: {
		attempts: number;
		remaining: number;
		unknown: number;
		tokens: { total: number | null; missing: number };
		httpRequests: number | null;
		charged: number;
		executed: number;
		reused: number;
	};
	attempts: { number: number; status: string; settlement: string; durationMs: number | null }[];
	tools: {
		tool: string;
		origin: string;
		source: string;
		status: string;
		startedAt: string;
		durationMs: number | null;
		reason?: string;
	}[];
};
