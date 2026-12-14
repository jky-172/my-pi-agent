// Read committed subscription results under the authenticated owner's current evidence permissions.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { canReadEvidence, taskContext } from "../analysis/execution.ts";
import { AnalysisRecords, type ToolPolicy } from "../analysis/task.ts";
import { Inbox, type InboxEntry, type Notification } from "./decision.ts";

export function inbox(harness: Harness, directory: string, policy: ToolPolicy = {}) {
	function visible(ownerId: string, row: InboxEntry) {
		if (row.scope.ownerId !== ownerId || row.item.ownerId !== ownerId) return false;
		return canReadEvidence(taskContext(directory, row.scope, policy), row.usesQueries);
	}

	async function entries(ownerId: string) {
		return (await harness.snapshot(Inbox, ownerId, context))?.items ?? [];
	}

	async function list(ownerId: string) {
		return (await entries(ownerId)).flatMap((row) =>
			row.item.kind === "notify" && visible(ownerId, row) ? [row.item] : [],
		);
	}

	async function get(ownerId: string, notificationId: string) {
		const row = (await entries(ownerId)).find(
			({ item }) => item.kind === "notify" && item.notificationId === notificationId,
		);
		if (row?.item.kind === "notify" && visible(ownerId, row)) return row.item;
	}

	async function markRead(ownerId: string, notificationId: string) {
		if (!(await get(ownerId, notificationId))) return false;
		return harness.commit(async (tx) => {
			const { items } = await tx.doc(Inbox, ownerId, null);
			const row = items.find(({ item }) => item.kind === "notify" && item.notificationId === notificationId);
			if (row?.item.kind !== "notify" || !visible(ownerId, row)) return false;
			row.item.read = true;
			return true;
		}, context);
	}

	async function pending(ownerId: string) {
		return (await entries(ownerId)).flatMap((row) =>
			row.item.kind === "review" && visible(ownerId, row) ? [row.item] : [],
		);
	}

	async function history(ownerId: string, reportId?: string) {
		const rows = (await entries(ownerId)).filter(
			(row) => (reportId === undefined || row.item.reportId === reportId) && visible(ownerId, row),
		);
		const records = await Promise.all(
			rows.map(({ item }) => harness.snapshot(AnalysisRecords, String(item.taskId), context)),
		);
		return records.flatMap((record, index) =>
			record?.report && record.trigger && record.decision && visible(ownerId, rows[index])
				? [{ ...record.report, trigger: record.trigger, decision: record.decision }]
				: [],
		);
	}

	return {
		list,
		get,
		markRead,
		pending,
		history,
		unreadCount: async (ownerId: string) => (await list(ownerId)).filter((n) => !n.read).length,
		report: async (ownerId: string, reportId: string) => (await history(ownerId, reportId)).at(0),
	};
}

export function formatNotification(item: Notification) {
	const { importPath, exportName, localName, file, line } = item.location;
	const change =
		item.changeType === "removal"
			? `${importPath} 不再导出 ${exportName}`
			: `${importPath} 的导出 ${exportName} 有破坏性变更`;
	const alias = exportName === localName ? exportName : `${exportName} as ${localName}`;
	const levels = { high: "高", medium: "中", low: "低" };
	const types = item.rule.changeTypes.map((type) => (type === "removal" ? "API 移除" : "破坏性变更"));
	return [
		`${item.projectId} 的依赖 ${item.packageName} ${item.targetVersion} 存在高影响变更。`,
		`${change}。`,
		`请核对 ${file}:${line} 的导入。`,
		`import { ${alias} } from "${importPath}"`,
		`命中已确认的规则 V${item.ruleVersion}，最低影响等级为${levels[item.rule.minimumImpact]}，变更类型为${types.join("或")}。`,
		item.evidenceSnippet,
		item.releaseUrl,
	].join("\n");
}
