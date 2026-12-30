// Verify the complete static grid before opening public checks, and both seals before opening answers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matchSymbol } from "../../../src/analysis/call-index.ts";
import type { Pool } from "../../../src/tools/call-usage.ts";
import { digest } from "../week3/cases.ts";
import { direct } from "../week3/diagnostics.ts";
import { acceptView, type Evidence, selectIds, view } from "../week3/protocol.ts";
import type { Group, Prediction, ScoreInput, Site } from "../week3/score.ts";
import { type Budget, plan } from "../week3-closeout/plan.ts";
import { digest as hash, store } from "../week3-closeout/seal.ts";
import { type Attempt, reserveAttempt, totals } from "./ledger.ts";

export type Task = ScoreInput & {
	language: "JS" | "TS";
	input: string;
	sha: string;
	source: string;
	packages: string;
	releases: string;
};
export type Frozen = { batch: string; root: string; budget: Budget; tasks: Task[] };
export type Cell = Prediction & { phase: string; inputDigest: string; runId: string; log: string | null };
export type Static = {
	evidence: Evidence;
	pool: Pool["ranked"];
	first: Prediction;
	lookups: { id: string; ids: string[] }[];
	attempts: Attempt[];
	cells: Cell[];
};
export type Execution = {
	logs: Parameters<typeof direct>[0];
	sources: Record<string, string>;
	roundMs: number[];
	attempts: Attempt[];
	cells: Cell[];
};
export type Trial = { task: Task; static: Static; execution: Execution };

export function binding(f: Frozen, task: Task, e: Evidence, group: Group) {
	const phase = group === "D" || group === "E" ? "public" : "static";
	const inputDigest = acceptView(group, e, view(group, e));
	const runId = digest([f.batch, f.root, task.caseId, task.input, group, phase, inputDigest]);
	return { caseId: task.caseId, group, phase, inputDigest, runId, log: phase === "public" ? (e.log ?? null) : null };
}

function grid(f: Frozen, task: Task, e: Evidence, rows: Cell[], groups: Group[]) {
	assert.equal(rows.length, groups.length, "cell_count");
	for (const group of groups) {
		const p = rows.find((row) => row.group === group);
		assert(p, "missing_or_duplicate");
		assert.partialDeepStrictEqual(p, binding(f, task, e, group), "wrong_binding");
		assert(["completed", "failed", "timeout", "not_run", "unsupported"].includes(p.status), "terminal");
		if (p.status !== "completed")
			assert(p.reason && p.sites.length === 0 && p.decision === "unknown", "missing_reason");
		if (group === "A")
			assert(
				p.sites.every((s) => s.kind === "import"),
				"import_only",
			);
		if (!["D", "E"].includes(group))
			assert(
				p.sites.every((s) => s.kind !== "diagnostic"),
				"early_diagnostic",
			);
	}
}
export function site({ file, line, column, entry, exportName, members, kind }: Site): Site {
	return { file, line, column, entry, exportName, members, kind };
}
export function query(pool: Pool["ranked"], id: string, snapshot: string) {
	const chosen = pool.find((p) => p.id === id);
	assert(chosen?.kind === "call" && chosen.snapshot === snapshot, "lookup_refused");
	const name = chosen.members[0] ?? chosen.exportName;
	return {
		id,
		ids: pool
			.filter((p) => p.snapshot === snapshot && p.entry === chosen.entry && matchSymbol(p, name))
			.map((p) => p.id),
	};
}
function rankCheck(p: Prediction, entry: Attempt | undefined, pool: Pool["ranked"]) {
	if (p.status !== "completed") return;
	assert(entry?.receipt, "missing_final");
	const ids: string[] = JSON.parse(entry.receipt.raw).ids;
	selectIds(ids, pool);
	const selected = ids.map((id) => pool.find((s) => s.id === id));
	assert.deepEqual(
		p.sites.filter((s) => s.kind !== "diagnostic"),
		selected.map((s) => {
			assert(s);
			return site(s);
		}),
		"ranking",
	);
}
function charges(f: Frozen, t: Task, entries: Attempt[], row: Prediction) {
	for (const [i, entry] of entries.entries()) {
		const { pending, timeoutMs } = reserveAttempt(
			entries.slice(0, i),
			f.budget,
			f.batch,
			t.caseId,
			entry.stage,
			entry.input,
			entry.tools,
			entry.at,
		);
		assert.deepEqual({ ...entry, receipt: null }, pending, "attempt");
		assert(!entry.receipt || entry.receipt.ms <= timeoutMs, "timeout");
	}
	const cost = totals(entries, f.budget, f.batch);
	assert.equal(row.microCny, cost.estimated, "cost");
	assert.equal(row.ms, cost.ms, "time");
	return cost;
}
export function checkStatic(f: Frozen, rows: Static[]) {
	assert.equal(f.tasks.length, 24, "task_count");
	assert.equal(new Set(f.tasks.map((t) => t.caseId)).size, 24, "unique_tasks");
	assert.equal(rows.length, 24, "static_count");
	for (const [i, { evidence: e, cells, pool, first, lookups, attempts }] of rows.entries()) {
		const t = f.tasks[i];
		assert.deepEqual(
			e,
			{
				caseId: t.caseId,
				sha: t.sha,
				from: t.from,
				to: t.to,
				source: t.source,
				packages: t.packages,
				releases: t.releases,
				named: e.named,
				pool: digest(pool),
				proposal: e.proposal,
			},
			"static_inputs",
		);
		assert(
			pool.every((p) => p.snapshot === t.source) && new Set(pool.map((p) => p.id)).size === pool.length,
			"snapshot",
		);
		grid(f, t, e, cells, ["A", "B", "R", "C"]);
		const arm = (g: Group) => {
			const p = cells.find((c) => c.group === g);
			assert(p);
			return p;
		};
		const c = arm("C");
		assert.deepEqual(arm("B").sites, pool.map(site), "pool");
		const rules = arm("R");
		if (rules.status === "completed") {
			const remaining = new Set(pool);
			for (const item of rules.sites) {
				const hit = pool.find(
					(p) => p.file === item.file && p.line === item.line && p.kind === item.kind && p.column === item.column,
				);
				assert(hit && remaining.delete(hit), "rule_candidate");
				assert.deepEqual(item, site(hit), "rule_binding");
			}
			assert.equal(remaining.size, 0, "rule_pool");
		}
		assert(arm("B").microCny === 0 && rules.microCny === 0, "static_charge");
		assert.deepEqual(
			lookups,
			lookups.map((l) => query(pool, l.id, t.source)),
			"query_drift",
		);
		assert(
			attempts.every((a) => ["proposal", "first", "lookup"].includes(a.stage)),
			"early_log",
		);
		const cost = charges(f, t, attempts, c);
		const ref = binding(f, t, e, "C").inputDigest;
		for (const a of attempts)
			assert.equal(
				a.input,
				a.stage === "proposal" ? t.releases : a.stage === "first" ? ref : digest([ref, lookups]),
				"request_drift",
			);
		const selectors = attempts.find((a) => a.stage === "first")?.receipt;
		if (lookups.length) {
			assert(selectors, "missing_selector");
			assert.deepEqual(
				JSON.parse(selectors.raw).find_call_usage,
				lookups.map((l) => l.id),
				"unauthorized_lookup",
			);
		}
		assert.equal(cost.tools, lookups.length, "tools");
		const proposal = attempts.find((a) => a.stage === "proposal")?.receipt;
		assert.equal(e.proposal, proposal ? digest(proposal.raw) : null, "proposal");
		const proposals = attempts.filter((a) => a.stage === "proposal");
		assert(
			attempts.slice(0, proposals.length).every((a) => a.stage === "proposal"),
			"proposal_order",
		);
		charges(f, t, proposals, arm("A"));
		if (arm("A").status === "completed") assert(proposal, "missing_proposal");
		assert(first.caseId === t.caseId && first.group === "C", "first");
		const initial = attempts.find((a) => a.stage === "first");
		if (initial) charges(f, t, attempts.slice(0, attempts.indexOf(initial) + 1), first);
		rankCheck(first, initial, pool);
		if (c.status === "completed") {
			assert(first.status === "completed" && attempts.at(-1)?.stage === "lookup", "missing_final");
			rankCheck(c, attempts.at(-1), pool);
		}
	}
}
export function checkPublic(f: Frozen, rows: Static[], runs: Execution[]) {
	checkStatic(f, rows);
	assert.equal(runs.length, 24, "public_count");
	for (const [i, { logs, sources, attempts, cells, roundMs }] of runs.entries()) {
		const t = f.tasks[i],
			s = rows[i];
		const log = digest(logs);
		grid(f, t, { ...s.evidence, log }, cells, ["D", "E"]);
		assert(
			roundMs.length === 4 && roundMs.every((n) => Number.isInteger(n) && n >= 0 && n <= 600000),
			"execution_time",
		);
		assert(
			logs.every((r, j) => r.error || r.version === (j % 2 ? t.to : t.from)),
			"installation",
		);
		const d = cells.find((p) => p.group === "D"),
			e = cells.find((p) => p.group === "E");
		assert(d && e);
		const diagnosis = direct(logs, sources);
		assert.equal(d.microCny, 0, "direct_charge");
		assert.deepEqual(d.sites, diagnosis.sites, "diagnostic");
		assert.equal(d.decision, diagnosis.decision, "decision");
		assert.equal(
			d.ms,
			roundMs.reduce((a, b) => a + b, 0),
			"runtime",
		);
		assert(
			attempts.every((a) => a.stage === "explain" && a.input === e.inputDigest),
			"public_phase",
		);
		charges(f, t, [...s.attempts, ...attempts], e);
		if (s.cells.find((p) => p.group === "C")?.status !== "completed")
			assert(!attempts.length && e.status === "not_run", "missing_C");
		if (e.status !== "completed") continue;
		const last = attempts.at(-1);
		rankCheck(e, last, s.pool);
		assert(last?.receipt);
		const answer = JSON.parse(last.receipt.raw);
		assert(
			answer.log === log && answer.caseId === t.caseId && answer.from === t.from && answer.to === t.to,
			"wrong_log",
		);
		assert.equal(answer.decision, e.decision, "verdict");
		const locations = e.sites.filter((r) => r.kind === "diagnostic");
		assert.deepEqual(locations, answer.diagnostics, "diagnostic_reference");
		for (const loc of locations) {
			const idx = diagnosis.sites.findIndex((r) => r.file === loc.file && r.line === loc.line);
			assert(idx >= 0 && answer.signature === diagnosis.signatures[idx], "wrong_diagnostic");
		}
		if (e.decision === "regression")
			assert(d.decision === "regression" && locations.length && e.claims.length, "unsupported_regression");
		if (e.decision === "passed")
			assert(logs.every((r) => !r.error && r.exit === 0) && e.claims.length, "unsupported_pass");
		assert(
			e.claims.every(
				(r) =>
					r.from === t.from &&
					r.to === t.to &&
					r.check === log &&
					r.scope === "tested" &&
					r.decision === e.decision,
			),
			"unsupported_claim",
		);
	}
}

function envelope(dir: string, name: string, data: unknown, mode: "write" | "read") {
	const raw = `${JSON.stringify(data)}\n`;
	if (mode === "write") store(dir, name, raw);
	assert.equal(hash(readFileSync(join(dir, name))), hash(raw), "archive_drift");
	return hash(raw);
}
export function staticSeal(f: Frozen, dir: string, rows: Static[], mode: "write" | "read") {
	checkStatic(f, rows);
	const layout = plan(
		f.batch,
		f.tasks.map((t) => t.caseId),
	);
	const results = envelope(dir, "static.json", rows, mode);
	return envelope(
		dir,
		"static-seal.json",
		{ batch: f.batch, root: f.root, inputs: digest(f), layout: digest(layout), results },
		mode,
	);
}
export function sealPredictions(
	f: Frozen,
	dir: string,
	rows: Static[],
	anchor: string,
	open: () => Execution[],
	mode: "write" | "read",
) {
	assert.equal(staticSeal(f, dir, rows, "read"), anchor, "static_seal");
	const runs = open();
	checkPublic(f, rows, runs);
	const results = envelope(dir, "execution.json", runs, mode);
	const root = envelope(dir, "prediction-seal.json", { batch: f.batch, staticSeal: anchor, results }, mode);
	return { root, trials: f.tasks.map((task, i) => ({ task, static: rows[i], execution: runs[i] })) };
}
export function reopen(f: Frozen, dir: string, anchor: string, pin: string) {
	const rows: Static[] = JSON.parse(readFileSync(join(dir, "static.json"), "utf8"));
	const out = sealPredictions(
		f,
		dir,
		rows,
		anchor,
		() => JSON.parse(readFileSync(join(dir, "execution.json"), "utf8")),
		"read",
	);
	assert.equal(out.root, pin, "prediction_root");
	return out.trials;
}
