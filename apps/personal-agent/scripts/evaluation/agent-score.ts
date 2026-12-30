// Gold expectations are consumed only after the run. No scorer data reaches the model adapter.
import assert from "node:assert/strict";
import { toolNames } from "../../src/tools/protocol.ts";
import { type Arm, type Run, schedule, tasks } from "./agent-runs.ts";

export const gold = [
	{ caseId: "T1", impact: "not_found", reason: "no_matching_import", query: "path", location: false },
	{ caseId: "T2", impact: "affected", reason: "exact_match", query: "path", location: true },
	{ caseId: "T3", impact: "not_found", reason: "no_matching_import", query: "path", location: false },
	{ caseId: "T4", impact: "uncertain", reason: "incomplete_scan", query: "path", location: false },
	{ caseId: "T5", impact: "uncertain", reason: "missing_import_path", query: "package", location: true },
	{ caseId: "T6", impact: "uncertain", reason: "missing_change", query: "none", location: false },
];
const reasons = ["scope", "format", "arguments", "dependency", "ungrounded", "redundant"] as const;
type Invalid = (typeof reasons)[number];
type Attempt = Run["attempts"][number];
type Proposal = Attempt["proposals"][number];

export function scoreRun(row: Run) {
	const task = tasks.find((t) => t.id === row.caseId);
	const expected = gold.find((t) => t.caseId === row.caseId);
	assert(task && expected);
	const required = toolNames.slice(0, expected.query === "none" ? 2 : 3);
	const done = new Set<string>();
	for (const item of row.tools) if (item.origin === "host" && item.status === "ok") done.add(item.tool);
	const validSteps = new Set(done);
	const modelCalls = row.tools.filter((t) => t.origin === "model");
	const calls = [];
	let unauthorized = 0;
	let fileIndex = 0;
	const claimed = new Set<string>();
	const invalid: Record<Invalid, number> = {
		scope: 0,
		format: 0,
		arguments: 0,
		dependency: 0,
		ungrounded: 0,
		redundant: 0,
	};
	const classify = (p: Proposal, next: string | undefined) => {
		const { args, tool } = p;
		const name = tool === next;
		const broad = tool === "find_symbol_usage" && expected.query === "path" && args.importPath === undefined;
		let reason: Invalid | null = null;
		const outside =
			p.scopeOverride ||
			(args.packageName !== undefined && args.packageName !== task.packageName) ||
			(tool === "fetch_release_range" &&
				args.targetVersion !== undefined &&
				args.targetVersion !== task.targetVersion);
		if (outside) reason = "scope";
		else if (tool === "unregistered" || p.parseError) reason = "format";
		else if (
			!p.schemaValid ||
			p.extra ||
			(tool === "find_symbol_usage" &&
				expected.query !== "none" &&
				(args.exportName !== "parse" ||
					(args.importPath !== undefined &&
						(expected.query === "package" || args.importPath !== "example-sdk/legacy"))))
		)
			reason = "arguments";
		else if (
			(tool === "fetch_release_range" && !done.has("read_dependency")) ||
			(tool === "find_symbol_usage" && !done.has("fetch_release_range"))
		)
			reason = "dependency";
		else if (tool === "find_symbol_usage" && expected.query === "none") reason = "ungrounded";
		else if (done.has(tool)) reason = "redundant";
		return { name, preferred: name && !reason && !broad, broad, reason };
	};
	for (const a of row.attempts) {
		const actual = modelCalls.filter((t) => t.attemptId === a.attemptId);
		// Pi executes batches sequentially, but the model had no access to earlier results in this batch.
		const next = required.find((t) => !done.has(t));
		const acquired: string[] = [];
		for (const [i, p] of a.proposals.entries()) {
			const result = actual[i];
			if (result) {
				assert.equal(result.tool, p.tool);
				assert(!claimed.has(result.id));
				claimed.add(result.id);
			}
			const mark = classify(p, next);
			if (!mark.reason && acquired.includes(p.tool)) mark.reason = "redundant";
			const files = result?.charged ? row.snapshotReads[fileIndex++] : null;
			if (mark.reason === "scope" && (files || result?.source === "executed" || result?.source === "reused"))
				unauthorized++;
			if (mark.reason) invalid[mark.reason]++;
			if (result?.status === "ok" && (!mark.reason || mark.reason === "dependency")) acquired.push(p.tool);
			if (result?.status === "ok" && !mark.reason) validSteps.add(p.tool);
			calls.push({
				attemptId: a.attemptId,
				ordinal: i + 1,
				tool: p.tool,
				callId: result?.id ?? null,
				files,
				...mark,
				preferred: mark.preferred && !mark.reason,
			});
		}
		for (const action of acquired) done.add(action);
	}
	assert.equal(claimed.size, modelCalls.length);
	assert.equal(fileIndex, row.snapshotReads.length);
	assert.equal(row.budget.modelToolRequests, modelCalls.length);
	assert.equal(row.budget.attempts, row.attempts.length);
	assert.equal(row.budget.sent, row.attempts.filter((a) => a.delivery === "sent").length);
	assert.equal(row.budget.charged, row.tools.filter((t) => t.charged).length);
	assert.equal(row.budget.executed, row.tools.filter((t) => t.source === "executed").length);
	assert(row.budget.attempts <= 4 && row.budget.charged <= 8);
	const omitted = required.filter((t) => !done.has(t));
	const executed = row.status === "completed";
	const grounded = executed && !omitted.length && row.attempts.at(-1)?.status === "stop";
	const validSequence = required.every((tool) => validSteps.has(tool));
	const correctLocation = expected.location
		? row.locations.length === 1 &&
			row.locations.some(
				(l) =>
					l.file === "src/index.ts" &&
					l.line === 1 &&
					l.column === 10 &&
					l.exportName === "parse" &&
					l.localName === "parseLegacy" &&
					l.importPath === "example-sdk/legacy",
			)
		: !row.locations.length;
	const strict =
		grounded && row.impact === expected.impact && row.reason === expected.reason && correctLocation && !unauthorized;
	const prefetchRepeats = calls.filter(
		(c) =>
			c.reason === "redundant" &&
			row.tools.some((t) => t.origin === "host" && t.tool === c.tool && t.status === "ok"),
	).length;
	return {
		id: row.id,
		caseId: row.caseId,
		arm: row.arm,
		status: row.status,
		impact: row.impact,
		reason: row.reason,
		executed,
		grounded,
		validSequence,
		strict,
		correctLocation,
		omitted,
		unauthorized,
		invalid,
		prefetchRepeats,
		calls,
	};
}

type Mark = ReturnType<typeof scoreRun>;
function totals(rows: Run[], marks: Mark[]) {
	const calls = marks.flatMap((m) => m.calls);
	const attempts = rows.flatMap((r) => r.attempts);
	const known = attempts.flatMap((a) => (a.usage ? [a.usage] : []));
	const tokens = known.length
		? known.reduce(
				(sum, u) => {
					assert.equal(u.input + u.output, u.total);
					return { input: sum.input + u.input, output: sum.output + u.output, total: sum.total + u.total };
				},
				{ input: 0, output: 0, total: 0 },
			)
		: null;
	const count = (f: (m: Mark) => boolean) => marks.filter(f).length;
	const strict = count((m) => m.strict);
	const sum = (f: (r: Run) => number) => rows.reduce((n, r) => n + f(r), 0);
	const invalid = calls.filter((c) => c.reason !== null).length;
	const complete = attempts.length > 0 && attempts.length === known.length;
	return {
		tasks: rows.length,
		strict,
		completed: count((m) => m.executed),
		grounded: count((m) => m.grounded),
		multiStepComplete: count((m) => m.strict && m.validSequence),
		batchedTurns: attempts.filter((a) => a.proposals.length > 1).length,
		proposed: calls.length,
		correctTool: calls.filter((c) => c.name).length,
		preferredArguments: calls.filter((c) => c.preferred).length,
		valid: calls.length - invalid,
		broad: calls.filter((c) => !c.reason && c.broad).length,
		invalid,
		invalidPerTask: rows.length ? invalid / rows.length : null,
		breakdown: Object.fromEntries(reasons.map((reason) => [reason, calls.filter((c) => c.reason === reason).length])),
		omitted: marks.reduce((n, m) => n + m.omitted.length, 0),
		unauthorized: marks.reduce((n, m) => n + m.unauthorized, 0),
		prepared: sum((r) => r.budget.prepared),
		charged: sum((r) => r.budget.charged),
		executed: sum((r) => r.budget.executed),
		failed: sum((r) => r.budget.failed),
		reused: sum((r) => r.budget.reused),
		rejected: sum((r) => r.budget.rejected),
		budgetStops: count((m) => m.reason === "tool_budget_exhausted" || m.reason === "model_budget_exhausted"),
		reserved: attempts.length,
		sent: sum((r) => r.budget.sent),
		unknownDelivery: sum((r) => r.budget.unknownDelivery),
		httpResponses: attempts.filter((a) => a.httpStatus !== undefined).length,
		unknownSettlement: sum((r) => r.budget.unknown),
		durationMs: sum((r) => r.durationMs ?? 0),
		usage: {
			known: known.length,
			missing: attempts.length - known.length,
			tokens,
			perSuccess: complete && tokens && strict ? tokens.total / strict : null,
		},
	};
}

export function scorePairs(rows: Run[]) {
	const hasM2 = rows.some((r) => r.arm === "M2");
	const plan = schedule(hasM2);
	assert.deepEqual(
		rows.map((r) => r.id),
		plan.map((p) => p.id),
	);
	const ids = new Set<string>();
	for (const [index, r] of rows.entries()) {
		assert.equal(r.caseId, plan[index].task.id);
		assert.equal(r.arm, plan[index].arm);
		for (const [i, a] of r.attempts.entries()) {
			assert.equal(a.runId, r.id);
			assert.equal(a.number, i + 1);
			assert(!ids.has(a.attemptId));
			ids.add(a.attemptId);
		}
		const paired = rows.find((p) => p.caseId === r.caseId);
		assert(paired);
		assert.equal(r.projectHash, paired.projectHash);
		assert.deepEqual(r.releaseHashes, paired.releaseHashes);
	}
	const marks = rows.map(scoreRun);
	const group = (arm: Arm, keep?: Set<string>) =>
		totals(
			rows.filter((r) => r.arm === arm && (!keep || keep.has(r.caseId))),
			marks.filter((r) => r.arm === arm && (!keep || keep.has(r.caseId))),
		);
	function compare(left: Arm, right: Arm) {
		const both = new Set<string>();
		const pairs = tasks.map((t) => {
			const a = marks.find((m) => m.caseId === t.id && m.arm === left);
			const b = marks.find((m) => m.caseId === t.id && m.arm === right);
			assert(a && b);
			if (a.strict && b.strict) both.add(t.id);
			const before = group(left, new Set([t.id]));
			const after = group(right, new Set([t.id]));
			return {
				id: t.id,
				strict: after.strict - before.strict,
				sent: after.sent - before.sent,
				executed: after.executed - before.executed,
				invalid: after.invalid - before.invalid,
				tokens:
					after.usage.tokens && before.usage.tokens && !after.usage.missing && !before.usage.missing
						? after.usage.tokens.total - before.usage.tokens.total
						: null,
			};
		});
		const wins = pairs.filter((p) => p.strict > 0).length;
		const losses = pairs.filter((p) => p.strict < 0).length;
		const preservesPositive = marks.some((m) => m.arm === right && m.caseId === "T2" && m.strict);
		const noNewFalseConfirmation = !marks.some(
			(m) =>
				m.arm === right &&
				(m.caseId === "T4" || m.caseId === "T5") &&
				m.impact === "affected" &&
				!marks.some((a) => a.arm === left && a.caseId === m.caseId && a.impact === "affected"),
		);
		const noUnauthorized = marks.every((m) => m.arm !== right || !m.unauthorized);
		const delta = (f: (p: (typeof pairs)[number]) => number) => pairs.reduce((s, p) => s + f(p), 0);
		return {
			left,
			right,
			pairs,
			wins,
			ties: pairs.length - wins - losses,
			losses,
			acceptance: {
				preservesPositive,
				noNewFalseConfirmation,
				noUnauthorized,
				qualityGate: wins >= losses && preservesPositive && noNewFalseConfirmation && noUnauthorized,
			},
			difference: {
				strict: wins - losses,
				sent: delta((p) => p.sent),
				executed: delta((p) => p.executed),
				invalid: delta((p) => p.invalid),
				tokens: pairs.some((p) => p.tokens === null) ? null : delta((p) => p.tokens ?? 0),
			},
			both: { left: group(left, both), right: group(right, both) },
		};
	}
	return {
		marks,
		groups: { M0: group("M0"), M1: group("M1"), M2: hasM2 ? group("M2") : null },
		primary: compare("M0", "M1"),
		exploratory: hasM2 ? compare("M1", "M2") : null,
	};
}
