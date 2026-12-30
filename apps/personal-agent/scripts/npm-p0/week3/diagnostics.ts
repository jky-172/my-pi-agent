// Verify raw public receipts. No probe, test assertion, client ranking or gold location enters D.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { bindReceipt, type Receipt, storeOnce, validateLog } from "../ab-session.ts";
import { base, publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { digest, dir, type Task } from "./cases.ts";
import { budget, record, withheld } from "./protocol.ts";
import type { Site } from "./score.ts";
import { lines, type StaticCase, staticBatch } from "./static.ts";

const staticSeal = "8aa3bc80d7994553fd108356906c636b84c31e928829fb94b5f7c39064c58b71";
export const runs = join(dir, "evidence/runs");
type PublicLog = {
	label: string;
	exit: number | null;
	error: string | null;
	text: string;
	version: string | null;
	entry: string | null;
};
export function receipts(task: Task) {
	const { plan, jobs, info } = task;
	const folder = info.caseId === "js-wacz" ? join(base, "days-9-10") : runs;
	const hashes: string[] = [];
	const all = jobs.map((job) => {
		const raw = safeRead(folder, `${job.task}-${job.label}.json`);
		hashes.push(hash(raw));
		const r: Receipt = JSON.parse(raw);
		bindReceipt(job, r);
		validateLog({ plan, prediction: job }, r);
		return r;
	});
	const taskId = jobs[0].task;
	const saved = JSON.parse(safeRead(folder, `${taskId}.json`));
	assert.deepEqual(saved.settlement, { task: taskId, receipts: hashes }, "receipt_settlement");
	if (info.caseId !== "js-wacz")
		assert.deepEqual(
			saved.result,
			all.map(({ label, issue, elapsedMs }) => ({ label, issue, elapsedMs })),
		);
	return all;
}

export function projectLog(task: Task, r: Receipt): PublicLog {
	const { info, left, right } = task;
	const side = r.label.startsWith("A") ? left : right;
	const row = r.rows.find((v) => v.phase === info.publicCheck);
	const install = r.rows.find((v) => v.phase === "install"),
		tree = r.rows.find((v) => v.phase === "tree");
	const missing = (error: string) => ({ label: r.label, exit: null, error, text: "", version: null, entry: null });
	if (r.issue || r.elapsedMs > budget.roundMs) return missing(r.issue ?? "timeout");
	if (install?.exit !== 0) return missing(install?.text.match(/^npm error code (\w+)$/m)?.[1] ?? "install_failed");
	if (tree?.exit !== 0 || !row) return missing("missing_tree_or_check");
	const { installed, entry, absent }: { installed: Record<string, string>; entry: string; absent: string[] } =
		JSON.parse(tree.text);
	const root = `node_modules/${info.packageName}`;
	assert.deepEqual(
		absent,
		Object.keys(side.tree).filter((k) => !Object.hasOwn(installed, k)),
		"absent_mismatch",
	);
	assert(
		absent.every((k) => side.tree[k].optional) &&
			Object.entries(installed).every(([k, v]) => side.tree[k]?.version === v),
		"tree_mismatch",
	);
	assert.equal(installed[root], side.root.version, "installed_version");
	assert(entry.startsWith(`${info.publicCheck === "load" ? "file://" : ""}/case/${root}/`), "entry_scope");
	if (info.publicCheck === "typecheck")
		assert.equal(installed["node_modules/typescript"], info.tsVersion, "ts_changed");
	return { label: r.label, exit: row.exit, error: null, text: row.text, version: installed[root], entry };
}

export function diagnostics(text: string, sources: Record<string, string>) {
	const rows: { site: Site; message: string }[] = [];
	const pattern =
		/^(?:file:\/\/\/case\/([^:\n]+):(\d+)\r?\n[^\n]*\n( *)\^+\r?\n([^\n]+)|(?:\/case\/)?(.+?)\((\d+),(\d+)\): (error TS\d+: [^\n]+))/gm;
	for (const m of text.matchAll(pattern)) {
		const file = m[1] ?? m[5],
			line = Number(m[2] ?? m[6]),
			column = m[3] !== undefined ? m[3].length + 1 : Number(m[7]);
		if (!Object.hasOwn(sources, file) || !/^.+\.[cm]?[jt]sx?$/.test(file)) continue;
		const source = sources[file].split(/\r?\n/)[line - 1];
		if (source === undefined || column < 1 || column > source.length + 1) continue;
		rows.push({
			site: { kind: "diagnostic", file, line, column, entry: "", exportName: "", members: [] },
			message: (m[4] ?? m[8]).trimEnd(),
		});
	}
	return rows;
}

export function direct(logs: PublicLog[], sources: Record<string, string>) {
	const [a, b, c, d] = logs;
	assert.deepEqual(
		logs.map((l) => l.label),
		["A1", "B1", "A2", "B2"],
	);
	const abstain = (reason: string) => ({
		sites: [] as Site[],
		decision: "unknown" as const,
		reason,
		signatures: [] as string[],
	});
	if (logs.some((l) => l.error)) return abstain(logs.find((l) => l.error)?.error ?? "unverified");
	const diff = (before: PublicLog, after: PublicLog) => {
		const old = diagnostics(before.text, sources);
		return diagnostics(after.text, sources).filter(
			({ site, message }) =>
				!old.some(
					(r) =>
						r.site.file === site.file &&
						r.site.line === site.line &&
						r.site.column === site.column &&
						r.message === message,
				),
		);
	};
	const first = diff(a, b),
		second = diff(c, d);
	if (
		a.exit !== c.exit ||
		b.exit !== d.exit ||
		a.entry !== c.entry ||
		b.entry !== d.entry ||
		first.length !== second.length ||
		first.some(({ site, message }, i) => {
			const other = second[i];
			return (
				site.file !== other.site.file ||
				site.line !== other.site.line ||
				site.column !== other.site.column ||
				message !== other.message
			);
		})
	)
		return abstain("unstable");
	const unique = first
		.filter(({ site }, i) => first.findIndex((x) => x.site.file === site.file && x.site.line === site.line) === i)
		.slice(0, 3);
	if (!unique.length)
		return abstain(a.exit ? "baseline_failed" : b.exit ? "no_source_diagnostic" : "no_new_diagnostic");
	return {
		sites: unique.map((x) => x.site),
		signatures: unique.map((x) => x.message),
		decision: a.exit === 0 && (b.exit === 1 || b.exit === 2) ? ("regression" as const) : ("unknown" as const),
		reason: a.exit ? "baseline_failed" : "repeated_new_diagnostic",
	};
}

export function publicBatch(cases: StaticCase[], mode: "capture" | "verify") {
	assert.equal(hash(safeRead(dir, "static-seal.json")), staticSeal, "static_unsealed");
	const items = cases.map(({ task, info, evidence, details, rows }) => {
		const all = receipts(task);
		const logs = all.map((r) => projectLog(task, r));
		const api = details.api.find((a) => a.entry === info.packageName);
		assert(api);
		for (const log of logs) {
			const target = (log.label.startsWith("A") ? api.before : api.after).target;
			if (log.entry && target.kind === "resolved") assert(log.entry.endsWith(`/${target.file}`), "resolved_entry");
		}
		const log = digest(logs);
		const visible = { ...evidence, log };
		const { sites, decision, reason, signatures } = direct(logs, task.plan.sources);
		const ms = all.reduce((n, r) => n + r.elapsedMs, 0);
		const check = `${info.caseId}/${info.publicCheck}/${log}`;
		const D = record("D", visible, {
			sites,
			status: "completed",
			decision,
			reason,
			ms,
			claims: sites.map((site) => ({ site, from: info.from, to: info.to, check, scope: "tested", decision })),
		});
		const E = withheld("E", visible, "missing_C_and_paid_grant");
		assert.equal(D.logDigest, E.logDigest);
		const [A, B, C, R] = rows;
		return {
			rows: [A, B, C, D, E],
			R,
			publication: {
				caseId: info.caseId,
				check,
				logs,
				signatures,
				log,
				rounds: all.map((r) => ({
					label: r.label,
					elapsedMs: r.elapsedMs,
					checkMs: r.rows.find((v) => v.phase === info.publicCheck)?.elapsedMs ?? null,
					diskBytes: r.diskBytes,
				})),
			},
		};
	});
	const predictions = items.flatMap((i) => i.rows);
	const rules = items.map((i) => i.R);
	const files = {
		"predictions.jsonl": lines(predictions),
		"rule-predictions.jsonl": lines(rules),
		"public.jsonl": lines(items.map((i) => i.publication)),
	};
	const seal = {
		staticSeal,
		...Object.fromEntries(
			Object.entries(files).map(([name, data]) => {
				if (mode === "capture") storeOnce(dir, name, data);
				assert.equal(hash(safeRead(dir, name)), hash(data), `prediction_mismatch:${name}`);
				return [name, hash(data)];
			}),
		),
	};
	if (mode === "capture") publish(dir, "prediction-seal.json", seal);
	assert.deepEqual(JSON.parse(safeRead(dir, "prediction-seal.json")), seal, "prediction_seal");
	return items;
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["capture"]);
	console.table(
		publicBatch(staticBatch("verify"), "capture").map(({ rows }) => ({
			id: rows[3].caseId,
			result: rows[3].decision,
			reason: rows[3].reason,
		})),
	);
}
