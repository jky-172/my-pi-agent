// The host routes authenticated user turns here. Parsing never creates an operation or grants authority.
import { parseUpgradeIntent, type UpgradeIntent } from "../agent/intent.ts";
import type { Rule } from "./subscription.ts";

type Subject = { projectId: string; packageName: string };
type PersonalIntent =
	| UpgradeIntent
	| { kind: "feedback" }
	| { kind: "temporary"; detail: "detailed" }
	| ({ kind: "subscribe" | "update"; rule: Rule } & Subject)
	| ({ kind: "pause" | "cancel" | "resume" } & Subject);

export function parsePersonalIntent(
	text: string,
	confirmed: Parameters<typeof parseUpgradeIntent>[1] = {},
): PersonalIntent {
	if (text.length > 1024) return parseUpgradeIntent(text, confirmed);
	if (/误报|报错了|事实纠正/.test(text)) return { kind: "feedback" };
	if (/这次.*详细/.test(text)) return { kind: "temporary", detail: "detailed" };
	if (!/订阅|关注|提醒/.test(text)) return parseUpgradeIntent(text, confirmed);

	// Reuse project, package, URL and batch checks. Long-term requests cannot inherit a one-off version.
	const scope = parseUpgradeIntent(
		text.replace(/订阅|提醒|(?<![\w@./-])(?:api|breaking|removal)(?![\w@./-])/gi, " "),
		{
			projectId: confirmed.projectId,
			packageName: confirmed.packageName,
		},
	);
	if (scope.kind === "unsupported") return scope;
	const { projectId, packageName } = scope;
	if (scope.releaseUrl || scope.targetVersion || (scope.kind === "clarify" && scope.missing.includes("releaseUrl")))
		return { kind: "unsupported", reason: "single_release", message: "请分开提交单版分析和长期订阅。" };
	if (!projectId || !packageName) {
		const missing: ("projectId" | "packageName")[] = [];
		if (!projectId) missing.push("projectId");
		if (!packageName) missing.push("packageName");
		return { kind: "clarify", missing, projectId, packageName, question: "请确认要关注的项目和 npm 包名。" };
	}
	const subject = { projectId, packageName };
	const pause = /暂停/.test(text);
	const resume = /恢复/.test(text);
	const cancel = /取消|停止关注/.test(text);
	const actions = Number(pause) + Number(resume) + Number(cancel);
	const create = /订阅|关注/.test(text);
	const removal = /移除|删除|(?<![\w@./-])removal(?![\w@./-])/i.test(text);
	const breaking = /破坏|不兼容|(?<![\w@./-])breaking(?![\w@./-])/i.test(text);
	if (
		/不要|不再|这次/.test(text) ||
		actions > 1 ||
		(!actions && !create && !/以后|今后|长期/.test(text)) ||
		(/只/.test(text) && !removal && !breaking && !/高影响/.test(text))
	)
		return {
			kind: "unsupported",
			reason: "ambiguous_preference",
			message: "请明确长期关注范围和允许提醒的变更类型。",
		};
	if (pause) return { kind: "pause", ...subject };
	if (resume) return { kind: "resume", ...subject };
	if (cancel) return { kind: "cancel", ...subject };
	const rule: Rule = {
		minimumImpact: /低影响/.test(text) ? "low" : /中影响|中等影响/.test(text) ? "medium" : "high",
		changeTypes: removal === breaking ? ["breaking", "removal"] : removal ? ["removal"] : ["breaking"],
	};
	return { kind: create ? "subscribe" : "update", ...subject, rule };
}
