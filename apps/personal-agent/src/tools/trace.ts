// The only tool data copied to telemetry is a count, a status or a host correlation field.
import { createHash } from "node:crypto";
import type { ReleaseRange } from "./fetch-release-range.ts";
import type { UsageResult } from "./find-symbol-usage.ts";
import type { Failure } from "./protocol.ts";
import type { Dependency } from "./read-dependency.ts";

type Outcomes = {
	read_dependency: Dependency;
	fetch_release_range: ReleaseRange;
	find_symbol_usage: UsageResult;
};
export type ToolTrace = {
	toolName: keyof Outcomes;
	toolCallId?: string;
	startedAt: string;
	endedAt: string;
	durationMs: number;
	kind: "ok" | Failure["kind"];
	reason?: string;
	evidenceCount: number;
	filesScanned: number;
	requests: number;
};

type FailureResult = Failure & { coverage?: ReleaseRange["coverage"] };

export async function observeTool<K extends keyof Outcomes, T extends Outcomes[K] | FailureResult>(
	toolName: K,
	execute: () => T | Promise<T>,
	onTrace?: (event: ToolTrace) => void,
	toolCallId?: string,
): Promise<T> {
	const start = performance.now();
	const startedAt = new Date().toISOString();
	const result = await execute();
	if (onTrace) {
		const event: ToolTrace = {
			toolName,
			startedAt,
			endedAt: new Date().toISOString(),
			durationMs: performance.now() - start,
			kind: result.kind,
			evidenceCount: 0,
			filesScanned: 0,
			requests: 0,
		};
		// The model controls Pi's wire ID. Keep it only in the live transcript.
		if (toolCallId) event.toolCallId = createHash("sha256").update(toolCallId).digest("hex");
		if (result.kind !== "ok") {
			event.reason = result.reason;
			event.requests = result.coverage?.requests ?? 0;
		} else {
			// TypeScript cannot narrow the generic return type by the corresponding key.
			switch (toolName) {
				case "read_dependency":
					event.evidenceCount = 1;
					break;
				case "fetch_release_range": {
					const range = result as ReleaseRange;
					event.evidenceCount = range.releases.length;
					event.requests = range.coverage.requests;
					if (range.coverage.gaps.length) event.reason = range.coverage.gaps[0];
					break;
				}
				case "find_symbol_usage": {
					const usage = result as UsageResult;
					event.evidenceCount = usage.matches.length;
					event.filesScanned = usage.coverage.filesScanned;
					if (usage.coverage.gaps.length) event.reason = usage.coverage.gaps[0];
					break;
				}
			}
		}
		try {
			onTrace(event);
		} catch {
			console.error("Tool trace listener failed");
		}
	}
	return result;
}
