// Only a reconstructed view can cross the prediction boundary. The host owns all paths and budgets.
import assert from "node:assert/strict";
import { digest } from "./cases.ts";
import type { Group, Prediction } from "./score.ts";

export const budget = {
	requests: 4,
	tools: 8,
	outputTokens: 2048,
	modelMs: 300000,
	roundMs: 600000,
	authorizedMicroCny: 0,
};
export const prompts = {
	model: "zai-org/GLM-5.3-Flash",
	provider: "siliconflow",
	proposal: "upgrade-5",
	verifier: "semantic-9",
	C: "Use only the supplied proposal and candidate IDs. Rank distinct source lines. Request find_call_usage only for a listed binding. Return IDs and supporting references.",
	E: "Preserve binding IDs. Cite the identical public diagnostic and version pair. Distinguish observed failure, checked scope and missing evidence.",
};
export type Usage = { requestOutputs: number[]; tools: number; modelMs: number; microCny: number };
export function verifyBudget(steps: Usage[], cap: number) {
	let requests = 0,
		tools = 0,
		ms = 0,
		fee = 0;
	for (const step of steps) {
		const counts = [...step.requestOutputs, step.tools, step.modelMs, step.microCny];
		assert(
			counts.every((n) => Number.isSafeInteger(n) && n >= 0),
			"invalid_usage",
		);
		assert(
			step.requestOutputs.every((n) => n <= budget.outputTokens),
			"output_limit",
		);
		requests += step.requestOutputs.length;
		tools += step.tools;
		ms += step.modelMs;
		fee += step.microCny;
	}
	assert(requests <= budget.requests && tools <= budget.tools && ms <= budget.modelMs && fee <= cap, "task_budget");
	assert(!requests || cap > 0, "paid_run_closed");
	return { requests, tools, ms, fee };
}

export type Evidence = {
	caseId: string;
	sha: string;
	from: string;
	to: string;
	source: string;
	packages: string;
	releases: string;
	proposal: string | null;
	pool: string;
	named: string;
	log?: string;
};
export function view(group: Group, e: Evidence) {
	const { caseId, sha, from, to, source, packages, releases, proposal, pool, named, log } = e;
	const task = { caseId, sha, from, to, source };
	switch (group) {
		case "A":
			return { ...task, named, releases, proposal };
		case "B":
			return { ...task, packages };
		case "R":
			return { ...task, packages, releases, pool };
		case "C":
			return { ...task, packages, releases, proposal, pool };
		case "D":
			assert(log, "logs_not_sealed");
			return { ...task, log };
		case "E":
			assert(log, "logs_not_sealed");
			return { ...task, packages, releases, proposal, pool, log };
	}
}

export function acceptView(group: Group, e: Evidence, received: unknown) {
	const expected = view(group, e);
	assert.deepEqual(received, expected, "forbidden_evidence");
	return digest(expected);
}

export type RecordRow = Prediction & {
	phase: "static" | "public";
	inputDigest: string;
	origin: "offline" | "not_run" | "historical";
	usage: Usage;
	logDigest: string | null;
};
export function record(group: Group, e: Evidence, p: Omit<Prediction, "caseId" | "group" | "microCny">): RecordRow {
	const phase = group === "D" || group === "E" ? "public" : "static";
	return {
		...p,
		group,
		caseId: e.caseId,
		inputDigest: acceptView(group, e, view(group, e)),
		phase,
		origin: p.status !== "completed" ? "not_run" : group === "D" && e.caseId === "js-wacz" ? "historical" : "offline",
		usage: { requestOutputs: [], tools: 0, modelMs: 0, microCny: 0 },
		microCny: 0,
		logDigest: phase === "public" ? (e.log ?? null) : null,
	};
}
export function withheld(group: "A" | "C" | "E", e: Evidence, reason: string) {
	return record(group, e, {
		status: reason === "no_ts_named_import" ? "unsupported" : "not_run",
		reason,
		sites: [],
		decision: "unknown",
		claims: [],
		ms: 0,
	});
}

export function selectIds(ids: string[], pool: { id: string; file: string; line: number }[]) {
	assert(
		ids.length ===
			Math.min(3, pool.filter((p, i) => pool.findIndex((x) => x.file === p.file && x.line === p.line) === i).length),
		"rank_count",
	);
	const selected = ids.map((id) => pool.find((p) => p.id === id));
	for (const [i, s] of selected.entries())
		assert(s && !selected.slice(0, i).some((p) => p?.file === s.file && p.line === s.line), "invalid_candidate");
	return selected;
}
