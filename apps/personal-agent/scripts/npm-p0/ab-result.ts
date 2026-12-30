// Interpret only measured checks. A failed file load does not count as a test assertion.
import assert from "node:assert/strict";
import semver from "semver";
import { type Label, order, type Prepared } from "./ab-plan.ts";
import { bindReceipt, type Receipt, validateLog } from "./ab-session.ts";

export type Observation = {
	label: Label;
	state: "pass" | "failed" | "unverified";
	reason?: string;
	signature?: string | null;
	binding?: string;
	probe?: boolean;
};
export function judge(rows: Observation[], extraChanges: number) {
	if (!rows.length) return { kind: "not_run", reason: "no_dispatch" };
	if (rows.length !== 4 || rows.some((r, i) => r.label !== order[i]))
		return { kind: "unverified", reason: "missing_round" };
	const [a, b, c, d] = rows;
	if (a.state !== "pass" || c.state !== "pass")
		return { kind: "unverified", reason: a.reason ?? c.reason ?? "baseline_failed" };
	if (b.state === "pass" && d.state === "pass") return { kind: "not_reproduced" };
	if (
		b.state === "failed" &&
		d.state === "failed" &&
		b.signature &&
		b.signature === d.signature &&
		b.binding &&
		b.binding === d.binding
	) {
		return {
			kind: "regression",
			signature: b.signature,
			binding: b.binding,
			attribution: extraChanges && !(b.probe && d.probe) ? "upgrade_only" : "package_entry",
		};
	}
	return { kind: "unverified", reason: b.reason ?? d.reason ?? "inconsistent_or_unrelated" };
}
type Result = {
	results: { name: string; tests: [string, string][] }[];
	coverage:
		| {
				file: string;
				spans: Record<string, { start: { line: number; column: number }; end: { line: number; column: number } }>;
				counts: Record<string, number>;
		  }
		| false;
};

function observe(p: Prepared, r: Receipt) {
	const { prediction, plan } = p;
	const { label, runId, rows } = r;
	const side = label.startsWith("A") ? p.left : p.right;
	const get = (name: string) => rows.find((v) => v.phase === name);
	const tree = get("tree");
	const log = `${prediction.task}-${label}.json`;
	const meta = {
		label,
		runId,
		log,
		elapsedMs: r.elapsedMs,
		exit: rows.map((v) => [v.phase, v.exit]),
		executed: 0,
		skipped: 0,
	};
	const gap = (reason: string) => ({
		...meta,
		state: "unverified" as const,
		reason,
		diagnostic:
			rows
				.find((v) => v.exit)
				?.text.split("\n")
				.find((l) => /error|Error|WARN/.test(l)) ?? null,
	});
	if (r.issue || r.elapsedMs > plan.timeout * 1000) return gap(r.issue ?? "timeout");
	const install = get("install");
	if (!install || install.exit !== 0) {
		const lock = JSON.parse(plan.sides[label.startsWith("A") ? "A" : "B"].lock);
		const peers: Record<string, string> = lock.packages[`node_modules/${plan.package}`].peerDependencies ?? {};
		const conflicts = Object.entries(peers).flatMap(([name, range]) => {
			const actual = side.tree[`node_modules/${name}`]?.version;
			return actual && !semver.satisfies(actual, range) ? [{ name, range, actual }] : [];
		});
		return { ...gap("install"), conflicts, signature: install?.text.match(/^npm error code (\w+)$/m)?.[1] ?? null };
	}
	if (!tree || tree.exit !== 0) return gap("tree");
	const { installed, entry, absent }: { installed: Record<string, string>; entry: string; absent: string[] } =
		JSON.parse(tree.text);
	const root = `node_modules/${plan.package}`;
	const expected = side.root.version;
	if (
		installed[root] !== expected ||
		!entry.startsWith(`${prediction.check === "esm" ? "file://" : ""}/case/${root}/`)
	)
		return gap("version_or_entry");
	const missing = Object.keys(side.tree).filter((k) => !Object.hasOwn(installed, k));
	assert.deepEqual(missing, absent, "tree_absent");
	if (
		missing.some((k) => !side.tree[k].optional) ||
		Object.keys(installed).some((k) => side.tree[k]?.version !== installed[k])
	)
		return gap("tree_mismatch");
	const index = label.startsWith("A") ? "before" : "after";
	const target = prediction.api?.entries[0]?.[index].target;
	if (target && (target.kind !== "resolved" || !entry.endsWith(`/${root}/${target.file}`)))
		return gap("resolution_mismatch");
	const facts = { ...meta, version: expected, entry, installed: Object.keys(installed).length, absent };
	if (prediction.check === "lint") {
		const lint = get("lint");
		assert(lint);
		const files: {
			filePath: string;
			errorCount: number;
			messages: { ruleId: string; line: number; column: number; message: string }[];
		}[] = lint.text.trimStart().startsWith("[") ? JSON.parse(lint.text) : [];
		const file = files.find((v) => v.messages.length);
		const first = file?.messages[0];
		const signature =
			file && first
				? `lint ${file.filePath.replace(/^\/case\//, "")}:${first.line}:${first.column} ${first.ruleId}`
				: null;
		return {
			...facts,
			state: "unverified" as const,
			reason: lint.exit ? "lint_failed_unlinked" : "configuration_only",
			checkedFiles: files.length,
			errors: files.reduce((n, v) => n + v.errorCount, 0),
			signature,
			diagnostic: first?.message ?? (lint.exit ? lint.text.slice(0, 250) : null),
		};
	}
	const test = get("test");
	assert(test);
	if (prediction.check === "jest") {
		const text = test.text.split("\n").find((l) => l.startsWith("RESULT "));
		if (!text) return { ...gap("no_jest_result"), ...facts };
		const data: Result = JSON.parse(text.slice(7));
		const tests = data.results.flatMap((t) => t.tests);
		const passed = tests.filter(([, s]) => s === "passed"),
			skipped = tests.filter(([, s]) => s === "pending").length;
		const coverage = data.coverage;
		const calls = prediction.ranked
			.filter((v) => v.kind === "call" && v.file === plan.fromFile)
			.map((v) => {
				const counts =
					coverage && coverage.file === `/case/${v.file}`
						? Object.entries(coverage.spans)
								.filter(
									([, span]) =>
										span.start.line === v.line &&
										span.start.column < v.column &&
										(span.end.line > v.line || span.end.column >= v.column),
								)
								.map(([id]) => coverage.counts[id])
						: [];
				return {
					site: v.evidenceRef,
					member: v.members[0],
					statementHits: counts.length ? Math.max(...counts) : null,
				};
			});
		const python = plan.projectId === "setup-python";
		const selected =
			data.results.length === 1 &&
			data.results[0].name === `/case/${plan.commands.test[5]}` &&
			(python
				? plan.commands.test[7] === "^validateVersion " &&
					passed.length === 10 &&
					passed.every(([name]) => name.startsWith("validateVersion "))
				: passed.length === 1 && passed[0][0].endsWith(plan.commands.test[7]));
		const ok =
			!test.exit &&
			selected &&
			passed.length + skipped === tests.length &&
			(python
				? calls.some((c) => c.member === "validRange" && c.statementHits === passed.length)
				: calls.some((c) => c.statementHits && c.statementHits > 0));
		return {
			...facts,
			executed: tests.length - skipped,
			skipped,
			calls,
			passed: passed.map((t) => t[0]),
			...(ok ? { state: "pass" as const } : { state: "unverified" as const, reason: "missing_related_assertion" }),
		};
	}
	const load = get("load"),
		call = get("call"),
		probe = get("probe");
	assert(load && call && probe);
	const fail = load.text.match(
		/^file:\/\/\/case\/([^:\n]+):(\d+)\r?\n[^\n]*\n( *)\^+\r?\n(SyntaxError: The requested module '([^']+)' does not provide an export named '([^']+)')/m,
	);
	if (load.exit) {
		const binding =
			fail &&
			prediction.ranked.find(
				(v) =>
					v.kind === "import" &&
					v.group === "production" &&
					v.file === fail[1] &&
					v.line === Number(fail[2]) &&
					v.column === fail[3].length + 1 &&
					v.entry === fail[5] &&
					v.exportName === fail[6],
			);
		if (!binding || !fail || load.exit !== 1) return { ...gap("unrelated_load"), ...facts };
		return {
			...facts,
			state: "failed" as const,
			binding: binding.evidenceRef,
			signature: `load ${fail[1]}:${fail[2]} ${fail[4]}`,
			probe: probe.exit === 1 && probe.text.includes(fail[4]),
			diagnostic: fail[0],
		};
	}
	const passed = Number(test.text.match(/^# pass (\d+)$/m)?.[1] ?? 0);
	const skipped = Number(test.text.match(/^# skipped (\d+)$/m)?.[1] ?? 0);
	const ok =
		load.text.trim() === "loaded WACZ" &&
		!call.exit &&
		call.text.includes("constructor matched") &&
		!test.exit &&
		passed > 0 &&
		!probe.exit &&
		probe.text.includes("default.sync matched");
	return {
		...facts,
		executed: passed + Number(test.text.match(/^# fail (\d+)$/m)?.[1] ?? 0),
		skipped,
		...(ok ? { state: "pass" as const } : { state: "unverified" as const, reason: "incomplete_checks" }),
	};
}

export function report(p: Prepared, receipts: Receipt[]) {
	const runs = receipts.map((r, i) => {
		bindReceipt(p.prediction.jobs[i], r);
		validateLog(p, r);
		return observe(p, r);
	});
	const { task, status, ranked, configRef, delta } = p.prediction;
	return {
		task,
		static: status,
		sites: ranked.map((v) => v.evidenceRef),
		configRef,
		runs,
		execution: judge(runs, delta.length - 1),
	};
}
