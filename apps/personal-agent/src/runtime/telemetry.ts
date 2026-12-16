// Persist only selected application events. Never forward provider payloads, exceptions or stack traces.
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import {
	createSqliteTelemetry,
	type SqliteTelemetry,
	type TelemetryBatch,
} from "@earendil-works/chord/telemetry-sqlite";
import type { AnalysisTrace } from "../analysis/task.ts";

const phases = [
	"read_dependency",
	"load_releases",
	"agent_analysis",
	"assess_impact",
	"finalize",
	"find_usage",
	"extract_changes",
];
const outcomes = ["committed", "failed", "shutdown", "interrupted"];
const events = [
	"phase_started",
	"authorized",
	"preparing",
	"tool",
	"agent_start",
	"reserved",
	"response_received",
	"settled",
	"tool_execution_start",
	"tool_execution_end",
	"validation_failed",
	"agent_end",
	"computed",
	"report_drafted",
	"inbox_drafted",
	...outcomes,
];

export async function openAnalysisTelemetry(directory: string) {
	const path = join(directory, "trace.sqlite");
	let db: Awaited<ReturnType<typeof openNodeSqliteDatabase>> | undefined;
	let store: SqliteTelemetry;
	try {
		if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return;
		db = await openNodeSqliteDatabase(path, { busyTimeoutMs: 100 });
		store = await createSqliteTelemetry(db);
	} catch {
		await db?.close().catch(() => {});
		return;
	}
	const pending = new Map<string, TelemetryBatch["spans"][number]["events"][number][]>();
	let closing = false;
	let failed = false;
	function record(e: AnalysisTrace) {
		const { traceId, executionId, phase, kind } = e;
		if (!traceId || !executionId || failed) return;
		try {
			const name = kind === "interrupted" && closing ? "shutdown" : (e.point ?? kind);
			const points = pending.get(traceId) ?? [];
			points.push({ name, timeMs: e.elapsedMs, attributes: {} });
			if (kind !== "committed" && kind !== "failed" && kind !== "interrupted") {
				pending.set(traceId, points);
				return;
			}
			pending.delete(traceId);
			const endedMs = Date.parse(e.at);
			// One real invocation, ending at the observed exit. Never synthesize an end for a killed process.
			store.ingest({
				metrics: [],
				spans: [
					{
						traceId,
						id: randomUUID(),
						name: "personal.analysis.phase",
						startedMs: endedMs - e.elapsedMs,
						endedMs,
						attributes: {
							executionId,
							phase,
							outcome: name,
							next: e.next ?? "",
							evidenceCount: e.evidenceRefs.length,
						},
						events: points,
						links: [],
						status: { status: kind === "committed" ? "ok" : "error" },
					},
				],
			});
		} catch {
			failed = true;
		}
	}
	async function read(traceId: string, runs: readonly string[]) {
		try {
			if (failed) return;
			await store.flush();
			const result = await store.getTrace(traceId);
			// Even a locally edited telemetry database cannot inject raw event data into exports.
			return (result?.spans ?? []).flatMap((s) => {
				const executionId = runs.find((id) => id === s.attributes.executionId);
				const phase = phases.find((p) => p === s.attributes.phase);
				const outcome = outcomes.find((o) => o === s.attributes.outcome);
				if (!executionId || !phase || !outcome || s.name !== "personal.analysis.phase") return [];
				return [
					{
						executionId,
						phase,
						outcome,
						next: phases.find((p) => p === s.attributes.next),
						startedAt: new Date(s.startedMs).toISOString(),
						durationMs: Number((s.endedMs - s.startedMs).toFixed(3)),
						evidenceCount: Number(s.attributes.evidenceCount),
						events: s.events
							.filter((e) => events.includes(e.name))
							.map((e) => ({ name: e.name, offsetMs: Number(e.timeMs) })),
					},
				];
			});
		} catch {
			return;
		}
	}
	return {
		record,
		read,
		closing() {
			closing = true;
		},
		async close() {
			await store.close().catch(() => {});
			await db?.close().catch(() => {});
		},
	};
}
export type Observation = NonNullable<Awaited<ReturnType<typeof openAnalysisTelemetry>>>;
