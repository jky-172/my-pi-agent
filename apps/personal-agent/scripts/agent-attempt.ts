// One real Durable process. Only the model and the upstream HTTP response are scripted.
import assert from "node:assert/strict";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	fauxAssistantMessage as answer,
	fauxToolCall as call,
	contentText,
	type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { scriptedModel, settings } from "../src/agent/model.ts";
import { demoAccess, demoRequest, freezeGithubInput, freezeInput } from "../src/analysis/snapshots.ts";
import type { Phase } from "../src/analysis/task.ts";
import { fixtures, releaseValidator } from "../src/dataset.ts";
import { type Lifecycle, withAgent } from "../src/runtime/startup.ts";
import { safeRead } from "../src/tools/project.ts";
import type { Stored } from "./analysis-attempt.ts";

export type AgentAttempt = {
	before?: Stored;
	lifecycle: Lifecycle[];
	phases: Phase[];
	programTools: string[];
	providerRequests: number;
	githubRequests: number;
	point?: string;
};

const [, , directory, target, budget] = process.argv;
assert(process.send && directory && target);
const observed: AgentAttempt = { lifecycle: [], phases: [], programTools: [], providerRequests: 0, githubRequests: 0 };

function pause(point: string) {
	if (target !== point) return;
	process.send?.({ ...observed, point } satisfies AgentAttempt);
	// Do not allow another callback to settle the reservation or commit additional evidence before SIGKILL.
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45_000);
	process.exit(3);
}

// Respond from the evidence in the actual Pi request, including the first request of a new process.
const respond: FauxResponseFactory = ({ messages }) => {
	observed.providerRequests++;
	pause("provider_received");
	const user = messages.find((m) => m.role === "user");
	assert(user);
	const text = contentText(user.content);
	if (text.includes("Limit recursive merge aliases")) return answer('{"reviewed":["r1"],"changes":[],"locations":[]}');
	const evidenceSnippet = "Removed `parse` from `example-sdk/legacy`.";
	assert(text.includes(evidenceSnippet));
	const symbol = { exportName: "parse", importPath: "example-sdk/legacy" };
	if (!text.includes("parseLegacy"))
		return answer(call("find_symbol_usage", { packageName: "example-sdk", ...symbol }), { stopReason: "toolUse" });
	return answer(
		JSON.stringify({
			reviewed: ["r1"],
			changes: [{ releaseId: 200, evidenceRef: "r1", changeType: "removal", evidenceSnippet, ...symbol }],
			locations: [{ file: "src/index.ts", line: 1, column: 10, localName: "parseLegacy", ...symbol }],
		}),
	);
};

const yaml = { ownerId: "demo", analysisId: "upgrade", projectId: "pi", packageName: "yaml", targetVersion: "2.9.1" };
const demo = demoRequest("upgrade");
let approvedRef: string | undefined;

await withAgent(
	directory,
	async (agent) => {
		if (target !== "resume") {
			const input =
				target === "load_releases"
					? freezeGithubInput(agent.directory, yaml, {
							...yaml,
							kind: "excerpt",
							root: join(fixtures, "projects/pi"),
						})
					: freezeInput(agent.directory, demo);
			approvedRef = input.projectSnapshotRef;
			await agent.submitAnalysis({ ...input, agent: settings("faux", "prepared", { PA_MAX_ATTEMPTS: budget }) });
		}
		const before = await agent.lookupAnalysis(demo.ownerId, demo.analysisId);
		assert(before);
		observed.before = before;
		if (before.state.status === "terminal") return;
		agent.harness.resume();
		await agent.harness.waitForTask(before.taskId, context);
	},
	{
		observe: (kind) => observed.lifecycle.push(kind),
		onTrace(trace) {
			if (trace.kind === "phase_started") observed.phases.push(trace.phase);
			if (trace.kind === "tool" && trace.tool) observed.programTools.push(trace.tool.toolName);
			if (trace.kind === "agent" && trace.point) pause(trace.point);
			if (trace.kind === "committed") pause(trace.phase);
		},
		tools: {
			authorize: (scope) =>
				scope.projectSnapshotRef === (approvedRef ?? observed.before?.input.projectSnapshotRef) &&
				(demoAccess(scope) ||
					(scope.source === "github" &&
						scope.ownerId === yaml.ownerId &&
						scope.projectId === yaml.projectId &&
						scope.packageName === yaml.packageName &&
						scope.targetVersion === yaml.targetVersion)),
			resolveModel: (config) => scriptedModel(Array.from({ length: config.maxModelAttempts }, () => respond)),
			async githubRequest() {
				observed.githubRequests++;
				const raw: unknown = JSON.parse(safeRead(fixtures, "releases/yaml-291.json"));
				assert(releaseValidator.check(raw));
				const { release } = raw;
				return Response.json([
					{
						id: release.releaseId,
						tag_name: release.tagName,
						published_at: release.publishedAt,
						html_url: release.releaseUrl,
						body: release.rawBody,
						draft: false,
						prerelease: false,
					},
				]);
			},
		},
	},
);
process.send(observed);
