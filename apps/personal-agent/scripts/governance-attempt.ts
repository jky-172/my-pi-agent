// One guard holder. Each receipt comes from Pi's Faux factory, independently of the task journal.
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, sep } from "node:path";
import { mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	fauxAssistantMessage as answer,
	fauxToolCall as call,
	contentText,
	type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { demoAccess, demoRequest, freezeInput } from "../src/analysis/snapshots.ts";
import type { Phase } from "../src/analysis/task.ts";
import { type Lifecycle, withAgent } from "../src/runtime/startup.ts";
import type { Stored } from "./analysis-attempt.ts";

export type Receipt = { kind: "receipt"; lock: boolean; release: boolean; query: boolean };
export type Observation = {
	kind: "boundary" | "finished";
	point: string;
	lifecycle: Lifecycle[];
	phases: Phase[];
	before: ReturnType<typeof opening>;
	snapshotReads: number;
	httpRequests: number;
	denials: number;
};

function opening(stored: Stored) {
	const { input, state, taskId, restarts, execution, journal, evidence } = stored;
	assert.equal(state.status, "pending");
	assert(execution);
	return {
		taskId: String(taskId),
		traceId: execution.traceId,
		deadline: execution.deadline,
		previousExecutions: execution.runs.map((r) => r.id),
		snapshot: input.projectSnapshotRef,
		checkpoint: state.checkpoint.phase,
		restarts,
		attemptIds: journal?.attempts.map((a) => a.attemptId) ?? [],
		statuses: journal?.attempts.map((a) => a.status) ?? [],
		evidence: evidence.map((e) => e.kind),
		queries: journal?.facts.queries.length ?? 0,
	};
}

const [, , directory, analysisId, point, snapshot] = process.argv;
assert(process.send && directory && analysisId && point);
const demo = demoRequest(analysisId);
let pinned = snapshot;
let before: Observation["before"] | undefined;
const lifecycle: Lifecycle[] = [];
const phases: Phase[] = [];
let denials = 0;
let httpRequests = 0;
let received = 0;
const reads = mock.method(fs, "readFileSync");
syncBuiltinESMExports();
let folder = "";

function observe(kind: Observation["kind"]) {
	assert(before);
	const snapshotReads = reads.mock.calls.filter((c) => String(c.arguments[0]).startsWith(folder)).length;
	process.send?.({
		kind,
		point,
		lifecycle,
		phases,
		before,
		snapshotReads,
		httpRequests,
		denials,
	} satisfies Observation);
}

function pause() {
	observe("boundary");
	// No JS callback can settle a request or advance a checkpoint before the parent kills this worker.
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45_000);
	process.exit(3);
}

const respond: FauxResponseFactory = ({ messages }, _options, state) => {
	const user = messages.find((m) => m.role === "user");
	const text = user ? contentText(user.content) : "";
	const evidenceSnippet = "Removed `parse` from `example-sdk/legacy`.";
	const release = text.includes(evidenceSnippet);
	const query = text.includes("parseLegacy");
	process.send?.({ kind: "receipt", lock: text.includes("1.0.0"), release, query } satisfies Receipt);
	assert(user);
	received = state.callCount;
	if (point === "provider_received" || (point === "third_request" && received === 3)) pause();

	const pkg = { packageName: demo.packageName };
	const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
	if (!release)
		return answer(
			[call("read_dependency", pkg), call("fetch_release_range", { ...pkg, targetVersion: demo.targetVersion })],
			{ stopReason: "toolUse" },
		);
	if (!query) return answer(call("find_symbol_usage", { ...pkg, ...symbol }), { stopReason: "toolUse" });
	return answer(
		JSON.stringify({
			reviewed: ["r1"],
			changes: [{ releaseId: 200, evidenceRef: "r1", changeType: "removal", evidenceSnippet, ...symbol }],
			locations: [{ file: "src/index.ts", line: 1, column: 10, localName: "parseLegacy", ...symbol }],
		}),
	);
};

try {
	await withAgent(
		directory,
		async (host) => {
			folder = join(host.directory, "snapshots") + sep;
			if (!snapshot) {
				const input = freezeInput(host.directory, demo);
				pinned = input.projectSnapshotRef;
				const agent = settings("faux", point === "third_request" ? "discover" : "prepared", {});
				await host.submitAnalysis({ ...input, agent });
			}
			// The trusted test harness captures only audit fields before scheduling any work.
			const stored = await host.lookupAnalysis(demo.ownerId, analysisId);
			assert(stored);
			before = opening(stored);
			host.harness.resume();
			await host.harness.waitForTask(stored.taskId, context);
		},
		{
			observe: (event) => lifecycle.push(event),
			onTrace(event) {
				if (event.kind === "phase_started") phases.push(event.phase);
				if (event.point === point && (point !== "response_received" || received === 2)) pause();
			},
			tools: {
				authorize(scope) {
					const allowed =
						point !== "revoked" &&
						demoAccess(scope) &&
						scope.projectId === demo.projectId &&
						scope.projectSnapshotRef === pinned;
					if (!allowed) denials++;
					return allowed;
				},
				// A spare response exposes an accidental request beyond the limit to the independent observer.
				resolveModel: (config) => scriptedModel(Array.from({ length: config.maxModelAttempts + 1 }, () => respond)),
				async githubRequest() {
					httpRequests++;
					throw new Error("Offline probe attempted HTTP");
				},
			},
		},
	);
	observe("finished");
} finally {
	reads.mock.restore();
	syncBuiltinESMExports();
}
