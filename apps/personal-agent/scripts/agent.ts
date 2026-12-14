// Public, offline project fixtures only. Each CLI request gets an isolated session because resume() wakes the whole session.
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	fauxAssistantMessage as answer,
	fauxToolCall as call,
	contentText,
	type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { parseUpgradeIntent } from "../src/agent/intent.ts";
import { type ModelSettings, scriptedModel, settings, siliconFlow } from "../src/agent/model.ts";
import {
	AnalysisError,
	type AnalysisInput,
	demoAccess,
	demoRequest,
	freezeInput,
	sameInput,
	subscriptionAnalysisId,
	verifySnapshots,
} from "../src/analysis/snapshots.ts";
import type { AnalysisTrace } from "../src/analysis/task.ts";
import { InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { requireManualSession, withAgent } from "../src/runtime/startup.ts";
import { exportTrace, inspectSessions } from "./trace.ts";

const [, , root, command, analysisId, projectId, question, start, experiment] = process.argv;
const inspect = command === "trace" || command === "report" || command === "export";
const resume = command?.startsWith("resume-");
const provider = resume ? command.slice("resume-".length) : command;

async function main() {
	if (root && command === "recent") return inspectSessions(root);
	if (root && command === "trace-task" && analysisId) return inspectSessions(root, analysisId);
	if (
		!root ||
		!analysisId ||
		!/^[A-Za-z0-9_-]{1,128}$/.test(analysisId) ||
		(!inspect && provider !== "faux" && provider !== "siliconflow") ||
		(!inspect && !resume && !question) ||
		(experiment && experiment !== "--experiment")
	)
		throw new AnalysisError(
			"invalid_input",
			"agent <目录> <faux|siliconflow|trace|trace-task|recent|export|report|resume-faux|resume-siliconflow> [ID] [项目 问题 [prepared|discover] [--experiment]]",
		);
	if (subscriptionAnalysisId.test(analysisId)) throw new AnalysisError("scope_denied", "unauthorized_task");
	let request: ReturnType<typeof demoRequest> | undefined;
	let selected: AnalysisInput | undefined;
	let config: ModelSettings | undefined;
	if (!inspect && !resume) {
		const intent = parseUpgradeIntent(question, { projectId });
		if (intent.kind !== "analyze_upgrade") return intent;
		const { packageName, targetVersion } = intent;
		const release = sample(intent.projectId, packageName, targetVersion);
		if (!release) return { kind: "unsupported", message: "请指定已授权的开发样例和对应目标版本。" };
		request = { ...demoRequest(analysisId, intent.projectId), packageName, targetVersion, releaseIds: [release] };
		config = settings(provider, start);
	}
	const events: AnalysisTrace[] = [];
	const started = performance.now();
	let rawCandidate: string | undefined;
	return withAgent(
		join(root, `analysis-${analysisId}`),
		async (host) => {
			if (!inspect) await requireManualSession(host.harness);
			const saved = await host.lookupAnalysis("demo", analysisId);
			if (saved && !demoAccess(saved.input)) throw new AnalysisError("scope_denied", "unauthorized_task");
			if (request && config) {
				if (saved) verifySnapshots(host.directory, saved.input);
				selected = { ...freezeInput(host.directory, request), agent: config };
				await host.submitAnalysis(selected);
			} else selected = saved?.input;
			if (!selected?.agent) throw new AnalysisError("invalid_input", "unknown_analysis");
			const before = await host.lookupAnalysis("demo", analysisId);
			if (!before) throw new AnalysisError("evidence_missing", "missing_record");
			if (!inspect && before.state.status !== "terminal") {
				if (
					!sameInput(before.input, selected) ||
					selected.agent.provider !== provider ||
					!demoAccess(selected) ||
					!sample(selected.projectId, selected.packageName, selected.targetVersion)
				)
					throw new AnalysisError("scope_denied", "unauthorized_task");
				const abort = () => {
					void host.harness.abortTask(before.taskId, context);
				};
				process.once("SIGINT", abort);
				try {
					host.harness.resume();
					await host.harness.waitForTask(before.taskId, context);
				} finally {
					process.off("SIGINT", abort);
				}
			}
			const record = await host.lookupAnalysis("demo", analysisId);
			if (!record) throw new AnalysisError("evidence_missing", "missing_record");
			const { input, taskId, journal, report, restarts, state } = record;
			const status = state.outcome?.status ?? state.status;
			if (!inspect && status !== "completed") process.exitCode = 1;
			if (command === "report") return { analysisId, taskId, status, report: report ?? null };
			if (inspect || !experiment) {
				const trace = await host.traceTask("demo", taskId);
				if (!trace) throw new AnalysisError("unavailable", "trace_unavailable");
				if (command === "export") {
					if (!projectId) throw new AnalysisError("invalid_input", "missing_export_path");
					return exportTrace(trace, projectId);
				}
				return trace;
			}
			const log = journal && {
				startedAt: journal.startedAt,
				endedAt: journal.endedAt,
				runs: journal.runs,
				preparation: journal.preparation,
				lock: (journal.facts.dependency ?? record.evidence.find((e) => e.kind === "read_dependency")?.value)
					?.evidence,
				releases: (journal.facts.range ?? record.evidence.find((e) => e.kind === "load_releases")?.value)?.releases,
				attempts: journal.attempts,
				calls: journal.calls,
				stop: journal.stop,
				issues: journal.issues,
				queries: journal.facts.queries.map((q) => ({
					query: q.query,
					coverage: q.coverage,
					total: q.matches.length,
					evidenceRefs: q.matches.map((m) => m.evidenceRef),
				})),
			};
			return {
				analysisId,
				taskId,
				status,
				restarts,
				input,
				checkpoint: state.checkpoint,
				error: state.outcome?.status === "failed" ? state.outcome.error.message : undefined,
				journal: log,
				evidenceRefs: record.evidence.map((e) => `${taskId}/${e.kind}`),
				report,
				rawCandidate,
				events,
				elapsedMs: performance.now() - started,
			};
		},
		{
			onTrace(e) {
				if (e.ownerId === "demo" && e.analysisId === analysisId) events.push(e);
			},
			tools: {
				resolveModel(config, input) {
					if (
						!selected ||
						input.analysisId !== analysisId ||
						!sameInput(selected, input) ||
						config.provider !== provider
					)
						throw new AnalysisError("scope_denied", "model_not_authorized");
					if (config.provider === "siliconflow") return siliconFlow(config);
					return scriptedModel(Array.from({ length: config.maxModelAttempts }, () => respond(input)));
				},
				observeCandidate:
					experiment === "--experiment"
						? (text) => {
								rawCandidate = text;
							}
						: undefined,
			},
		},
	);
}

function sample(project: string, name: string, version: string) {
	if (project === "pi" && name === "yaml" && version === "2.9.1") return "yaml-291";
	if (!["project-a", "project-b", "barrel", "direct", "other"].includes(project) || name !== "example-sdk") return;
	if (version === "2.0.0") return "legacy-2";
	if (version === "1.1.1") return "symbol-passive";
	if (version === "1.1.0") return "symbol";
}

// A repeatable transport for the CLI demo. Only the host evaluates the actual import and decides impact.
function respond({ packageName, targetVersion }: AnalysisInput): FauxResponseFactory {
	return ({ messages }) => {
		const user = messages.find((m) => m.role === "user");
		const text = user ? contentText(user.content) : "";
		const tool = (name: string, args: Record<string, string>) => answer(call(name, args), { stopReason: "toolUse" });
		if (!text.includes('"lock":')) return tool("read_dependency", { packageName });
		if (!text.includes('"releases":')) return tool("fetch_release_range", { packageName, targetVersion });
		if (packageName === "yaml") return answer('{"reviewed":["r1"],"changes":[],"locations":[]}');
		const legacy = targetVersion === "2.0.0";
		const passive = targetVersion === "1.1.1";
		const path = legacy ? "example-sdk/legacy" : null;
		if (text.includes('"queries":[]'))
			return tool("find_symbol_usage", { packageName, exportName: "parse", ...(path && { importPath: path }) });
		const evidenceSnippet = legacy
			? "Removed `parse` from `example-sdk/legacy`."
			: passive
				? "The `parse` function has been removed."
				: "Removed `parse`.";
		return answer(
			JSON.stringify({
				reviewed: ["r1"],
				changes: [
					{
						releaseId: legacy ? 200 : passive ? 111 : 110,
						evidenceRef: "r1",
						changeType: "removal",
						exportName: "parse",
						importPath: path,
						evidenceSnippet,
					},
				],
				locations: [],
			}),
		);
	};
}

try {
	console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
	console.error(
		error instanceof AnalysisError
			? error.message
			: error instanceof InstanceBusyError
				? "instance_busy"
				: "agent_failed",
	);
	process.exitCode = 1;
}
