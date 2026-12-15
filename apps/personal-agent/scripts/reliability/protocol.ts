// Shared evidence format for each owned process. Business time never measures downtime.

import plan from "../../experiments/reliability/plan.json" with { type: "json" };
import type { AnalysisTrace } from "../../src/analysis/task.ts";
import type { Lifecycle } from "../../src/runtime/startup.ts";
import type { Admission, CheckTrace } from "../../src/scheduler/scheduler.ts";
import type { State } from "./state.ts";

export { plan };
export type Fixture = keyof typeof plan.fixtures;
export type Scenario = {
	scenario: string;
	faultPoint: string;
	fixtureId: Fixture;
	category: "normal" | "recovery" | "stop" | "control";
	expected: string;
};
export type Boundary = { point: string; taskId: number; analysisId: string; releaseId: number; at: string; ms: number };
export type Sample = {
	pid: number;
	lifecycle: { kind: Lifecycle; ms: number }[];
	scans: CheckTrace[];
	admissions: Admission[];
	phases: Pick<AnalysisTrace, "taskId" | "phase" | "kind" | "next" | "point" | "error">[];
	tools: string[];
	requests: number;
	pages: number;
	before?: State;
	after?: State;
	boundary?: Boundary;
	resume?: number;
	readable?: number;
	readAt?: string;
	client?: {
		sessionHash: string;
		pausedAt?: number;
		tasks: number;
		notifications: number;
		reports: string[];
		ids: string[];
		feedback?: string;
	};
	extra?: Record<string, unknown>;
};
export type Attempt = {
	pid?: number;
	role: string;
	startedAt: string;
	start: number;
	exit?: number;
	code?: number | null;
	signal?: NodeJS.Signals | null;
	timeout: boolean;
	hit: boolean;
	sample?: Sample;
	stderr?: string;
};
export type Run = Scenario & {
	runId: string;
	attempts: Attempt[];
	status: "not_run" | "passed" | "failed" | "not_triggered" | "timeout" | "blocked";
	manual: number;
	difference?: string;
	details?: Record<string, unknown>;
};
export function now() {
	return Number(process.hrtime.bigint() / 1000n) / 1000;
}
