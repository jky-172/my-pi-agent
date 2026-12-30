// Route explicit user turns and confirmation clicks through the existing application services.
import { compile, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { canReadEvidence, taskContext } from "../analysis/execution.ts";
import type { Agent } from "../runtime/startup.ts";
import { parsePersonalIntent } from "../subscriptions/intent.ts";
import { ruleSchema, type Subscription as StoredSubscription } from "../subscriptions/subscription.ts";
import { AnalysisError, packageNameSchema, stableVersion } from "../tools/protocol.ts";
import type {
	ChatReply,
	ChatRequest,
	Notification,
	Pending,
	Proposal,
	ProposalRequest,
	Subscription,
} from "./contracts.ts";
import type { WorkbenchHost } from "./offline.ts";
import { tasks } from "./tasks.ts";

const projectId = str({ pattern: "^[a-z0-9][a-z0-9-]*$", maxLength: 128 });
const subscriptionId = str({ pattern: "^[a-f0-9-]{36}$" });
const subject = { projectId, packageName: packageNameSchema };
const change = compile(
	union([
		obj({ kind: lit("create"), ...subject, rule: ruleSchema }),
		obj({ kind: lit("update"), subscriptionId, rule: ruleSchema }),
		obj({ kind: oneOf(["pause", "cancel"]), subscriptionId }),
		obj({ kind: lit("resume"), subscriptionId, mode: oneOf(["catchUp", "skip"]) }),
		obj({ kind: lit("terminate"), ...subject }),
	]),
);
const turn = compile(
	obj({
		requestId: str({ pattern: "^[a-zA-Z0-9_-]+$", maxLength: 128 }),
		projectId,
		message: str({ pattern: "\\S", maxLength: 1024 }),
		packageName: opt(packageNameSchema),
		targetVersion: opt(stableVersion),
		reportId: opt(str({ pattern: "^report-[1-9][0-9]{0,15}$" })),
	}),
);

export function workbench(agent: Agent, host: WorkbenchHost, ownerId: string) {
	const { subscriptions, inbox, directory } = agent;
	const history = tasks(agent, host.tools, ownerId);

	function projects() {
		return host
			.projects()
			.filter(({ projectId, packageName }) =>
				canReadEvidence(taskContext(directory, host.scope(ownerId, projectId, packageName), host.tools), false),
			);
	}

	async function propose(request: ProposalRequest): Promise<Proposal> {
		if (request.kind === "terminate") {
			const { projectId, packageName } = request;
			const { operationId } = await subscriptions.proposeCancellation(ownerId, { projectId, packageName });
			return { kind: "terminate", operationId, projectId, packageName };
		}
		const command =
			request.kind === "create"
				? {
						...request,
						source: "offline" as const,
						intervalMs: 5000,
						projectSnapshotRef: host.scope(ownerId, request.projectId, request.packageName).projectSnapshotRef,
					}
				: request;
		const { operationId, kind, mode, before, after } = await subscriptions.propose(ownerId, command);
		return { operationId, kind, mode, before: before && config(before), after: config(after) };
	}

	async function chat(request: ChatRequest): Promise<ChatReply> {
		const { message, projectId, requestId, reportId } = request;
		const project = projects().find((item) => item.projectId === projectId);
		if (!project) throw new AnalysisError("scope_denied", "project_access_denied");
		const report = reportId ? await history.report(reportId) : undefined;
		if (reportId && (!report || report.projectId !== projectId))
			throw new AnalysisError("scope_denied", "report_denied");
		const confirmed = {
			projectId,
			packageName: request.packageName ?? report?.packageName,
			targetVersion: request.targetVersion ?? report?.targetVersion,
		};
		const intent = parsePersonalIntent(message, confirmed);
		const correction = /误报|报错了|事实纠正|漏报|遗漏了|漏掉|没有被使用|判断正确|证据不足|等级不准确|解释不准确/;
		if (intent.kind === "feedback" || correction.test(message)) {
			// Split a mixed turn into two explicit actions. No proposal is accepted by saving feedback.
			const preference = message
				.split(/[。；;！？\n]|[，,](?=\s*(?:以后|今后|长期|这条|这次|这个|误报|漏报))/)
				.find((part) => !correction.test(part) && /(?:以后|今后|长期).*(?:提醒|关注|订阅)/.test(part))
				?.trim();
			const feedbackType = /误报|没有被使用/.test(message)
				? "false_positive"
				: /漏报|遗漏了|漏掉/.test(message)
					? "false_negative"
					: /判断正确/.test(message)
						? "correct"
						: /证据不足/.test(message)
							? "evidence"
							: /等级不准确/.test(message)
								? "severity"
								: /解释不准确/.test(message)
									? "explanation"
									: "other";
			return { kind: "feedback", reportId, feedbackType, preference };
		}
		if (/^(?:以后|今后|长期)(?:不要|不再)提醒这(?:种|类)变更[。！]?$/.test(message.trim())) {
			const notice = (await inbox.list(ownerId)).find((item) => item.reportId === reportId);
			if (!report || !notice || report.packageName !== confirmed.packageName)
				return { kind: "unsupported", message: "请打开对应的收件箱报告，或在长期订阅中选择提醒类型。" };
			const sub = (await subscriptions.list(ownerId)).find((s) => s.subscriptionId === report.subscriptionId);
			if (!sub || sub.status === "cancelled" || !sub.rule.changeTypes.includes(notice.changeType))
				return { kind: "unsupported", message: "原订阅已停止或已排除这种变更。" };
			const changeTypes = sub.rule.changeTypes.filter((type) => type !== notice.changeType);
			if (!changeTypes.length)
				return {
					kind: "unsupported",
					message: "这是最后一种提醒类型。请明确选择暂停订阅，或在长期订阅中改选其他类型。",
				};
			const rule = { ...sub.rule, changeTypes };
			return {
				kind: "proposal",
				proposal: await propose({ kind: "update", subscriptionId: sub.subscriptionId, rule }),
			};
		}
		switch (intent.kind) {
			case "unsupported":
				return { kind: intent.kind, message: intent.message };
			case "clarify":
				return {
					kind: "clarify",
					question: intent.question,
					packageName: intent.packageName,
					targetVersion: intent.targetVersion,
					intent: /订阅|关注|提醒/.test(message) ? "subscription" : "analysis",
				};
			case "temporary":
				return { kind: "temporary", reportId };
			case "analyze_upgrade": {
				const { packageName, targetVersion } = intent;
				const input = host.analysis(ownerId, requestId, projectId, packageName, targetVersion);
				if (!input)
					return { kind: "unsupported", message: "离线演示仅支持 example-sdk 的 2.0.0、1.1.0 和 1.1.1 版本。" };
				const { taskId } = await agent.submitAnalysis(input);
				return { kind: "task", taskId, packageName, targetVersion };
			}
		}
		const { packageName } = intent;
		if (packageName !== project.packageName)
			return { kind: "unsupported", message: "当前项目只授权了 example-sdk 的本地演示。" };
		const active = (await subscriptions.list(ownerId)).find(
			(s) => s.projectId === projectId && s.packageName === packageName && s.status !== "cancelled",
		);
		if (intent.kind === "subscribe" || intent.kind === "update") {
			const rule = intent.rule;
			const proposal = active
				? await propose({ kind: "update", subscriptionId: active.subscriptionId, rule })
				: await propose({ kind: "create", projectId, packageName, rule });
			return { kind: "proposal", proposal };
		}
		if (!active) return { kind: "unsupported", message: "当前项目和依赖没有可操作的订阅。" };
		const { subscriptionId } = active;
		if (intent.kind === "resume") return { kind: "resume", subscriptionId };
		return { kind: "proposal", proposal: await propose({ kind: intent.kind, subscriptionId }) };
	}

	return {
		projects,
		history,
		corrections: agent.feedback,
		improvements(projectId: string) {
			const project = projects().find((item) => item.projectId === projectId);
			if (!project) return;
			return agent.evolution.records(host.scope(ownerId, projectId, project.packageName));
		},
		chat(raw: unknown) {
			if (!turn.check(raw)) throw new AnalysisError("invalid_input", "invalid_turn");
			return chat(raw);
		},
		propose(raw: unknown) {
			if (!change.check(raw)) throw new AnalysisError("invalid_input", "invalid_proposal");
			return propose(raw);
		},
		async operations(id: string, action: string) {
			if (action === "reject") {
				await subscriptions.reject(ownerId, id);
				return { status: "rejected" };
			}
			if (action === "cancel") return subscriptions.confirmCancellation(ownerId, id);
			if (action !== "confirm") return;
			const { subscriptionId, status, ruleVersion, revision } = await subscriptions.confirm(ownerId, id);
			return { subscriptionId, status, ruleVersion, revision };
		},
		async subscriptions(): Promise<Subscription[]> {
			return (await subscriptions.list(ownerId)).map((sub) => ({
				...config(sub),
				subscriptionId: sub.subscriptionId,
				revision: sub.revision,
				lastCheckAt: sub.schedule.lastCheckAt,
				attempts: sub.schedule.attempts,
				lastError: sub.schedule.lastError,
				nextCheckAt: sub.status === "active" ? sub.schedule.nextCheckAt : undefined,
			}));
		},
		async notifications(): Promise<Notification[]> {
			return (await inbox.list(ownerId)).reverse().map((n) => ({
				...entry(n),
				notificationId: n.notificationId,
				read: n.read,
				impactLevel: n.impactLevel,
				changeType: n.changeType,
				file: n.location.file,
				line: n.location.line,
			}));
		},
		async pending(): Promise<Pending[]> {
			return (await inbox.pending(ownerId))
				.reverse()
				.map((n) => ({ ...entry(n), evidenceSnippet: n.evidenceSnippet }));
		},
		markRead: async (id: string) => ((await inbox.markRead(ownerId, id)) ? { read: true } : undefined),
	};
}

function config({
	projectId,
	packageName,
	status,
	installedVersion,
	intervalMs,
	rule,
	ruleVersion,
}: Pick<
	StoredSubscription,
	"projectId" | "packageName" | "status" | "installedVersion" | "intervalMs" | "rule" | "ruleVersion"
>) {
	return { projectId, packageName, status, installedVersion, intervalMs, rule, ruleVersion };
}

function entry({ projectId, packageName, taskId, reportId, targetVersion, createdAt, reason, ruleVersion }: Pending) {
	return { projectId, packageName, taskId, reportId, targetVersion, createdAt, reason, ruleVersion };
}
