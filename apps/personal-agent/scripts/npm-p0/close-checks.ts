// Recheck the evidence behind the paired verdict without changing historical reports.
import assert from "node:assert/strict";
import { posix } from "node:path";
import ts from "typescript";
import { matchSymbol } from "../../src/analysis/call-index.ts";
import { frozenProgram } from "../../src/analysis/frozen-program.ts";
import { order, type Prepared } from "./ab-plan.ts";
import { type Observation, report } from "./ab-result.ts";
import type { Receipt } from "./ab-session.ts";

type Span = { start: { line: number; column: number }; end: { line: number; column: number | null } };
type JestResult = {
	results: { name: string; tests: [string, string][] }[];
	coverage: false | { file: string; spans: Record<string, Span>; counts: Record<string, number> };
};

/** Require all four original receipts and independently verify the scope of each measured result. */
export function checkRuns(p: Prepared, receipts: Receipt[]) {
	assert.deepEqual(
		receipts.map((r) => r.label),
		order,
		"round_order",
	);
	const { task, execution, runs: observations } = report(p, receipts);
	const { check, ranked, api } = p.prediction;
	const selected = check === "jest" ? jestSelection(p) : null;
	const unboundHints =
		api?.entries.flatMap((entry) =>
			entry.after.hints
				.filter((h) => !ranked.some((r) => r.entry === entry.entry && r.kind === "call" && matchSymbol(r, h.name)))
				.map((h) => h.name),
		) ?? [];
	const runs = receipts.map((receipt, i) => {
		const { label, runId, rows } = receipt;
		const observation: Observation = observations[i];
		const meta = { label, runId };
		const install = rows.find((v) => v.phase === "install");
		if (install?.exit) {
			assert.equal(rows.at(-1), install, "after_failed_install");
			return {
				...meta,
				kind: "install" as const,
				exit: install.exit,
				code: install.text.match(/^npm error code (\S+)$/m)?.[1] ?? null,
				diagnostic: install.text.match(/^npm error (?!code |A complete log).+$/m)?.[0] ?? null,
				issue: receipt.issue,
			};
		}
		const reason = observation.reason;
		if (observation.state === "unverified" && reason !== "lint_failed_unlinked" && reason !== "configuration_only")
			return { ...meta, kind: "gap" as const, reason: reason ?? null };
		if (selected) return { ...meta, ...jestEvidence(p, receipt, selected) };
		if (check === "lint") return { ...meta, ...lintEvidence(p, receipt) };
		return { ...meta, ...moduleEvidence(p, receipt, observation) };
	});
	return { task, check, execution, runs, unboundHints };
}

// Reconstruct literal suites, including string tables expanded by it.each, without executing the client.
function testCases(test: ts.SourceFile) {
	const cases: { fullName: string; body: ts.Node }[] = [];
	function visit(node: ts.Node, prefix: string) {
		if (ts.isCallExpression(node) && ts.isCallExpression(node.expression)) {
			const each = node.expression.expression;
			if (
				ts.isPropertyAccessExpression(each) &&
				each.name.text === "each" &&
				ts.isIdentifier(each.expression) &&
				["it", "test"].includes(each.expression.text)
			) {
				const values = node.expression.arguments[0];
				const [title, body] = node.arguments;
				assert(
					ts.isArrayLiteralExpression(values) &&
						ts.isStringLiteralLike(title) &&
						title.text.includes("%s") &&
						body,
					"dynamic_jest_cases",
				);
				for (const value of values.elements) {
					assert(ts.isStringLiteralLike(value), "dynamic_jest_case");
					cases.push({ fullName: prefix + title.text.replace("%s", () => value.text), body });
				}
				return;
			}
		}
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
			const name = node.expression.text;
			if (["describe", "it", "test"].includes(name)) {
				const [title, body] = node.arguments;
				assert(ts.isStringLiteralLike(title) && body, "dynamic_jest_title");
				const fullName = prefix + title.text;
				if (name === "describe") visit(body, `${fullName} `);
				else cases.push({ fullName, body });
				return;
			}
		}
		ts.forEachChild(node, (child) => visit(child, prefix));
	}
	visit(test, "");
	return cases;
}

// Only direct expect(namespace.function(...)) assertions on the instrumented file qualify.
function jestSelection({ plan, prediction }: Prepared) {
	const args = plan.commands.test;
	const file = args[args.indexOf("--runTestsByPath") + 1];
	const pattern = new RegExp(args[args.indexOf("-t") + 1], "i");
	const { program, units } = frozenProgram([file, plan.fromFile].map((f) => ({ file: f, source: plan.sources[f] })));
	const test = units.get(file);
	const source = units.get(plan.fromFile);
	assert(test && source);
	const checker = program.getTypeChecker();
	const targets = new Set<string>();
	function findAssertions(node: ts.Node) {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "expect") {
			const value = node.arguments[0];
			if (!value || !ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression)) return;
			const member = value.expression;
			const binding = checker.getSymbolAtLocation(member.expression)?.declarations?.[0];
			if (!binding || !ts.isNamespaceImport(binding)) return;
			const spec = binding.parent.parent.moduleSpecifier;
			if (
				ts.isStringLiteralLike(spec) &&
				posix.join(posix.dirname(file), spec.text) === plan.fromFile.replace(/\.ts$/, "")
			)
				targets.add(member.name.text);
		}
		ts.forEachChild(node, findAssertions);
	}
	const cases = testCases(test);
	const matches = cases.filter((c) => pattern.test(c.fullName));
	assert.equal(matches.length, 1, "ambiguous_jest_target");
	findAssertions(matches[0].body);
	assert(targets.size, "missing_assertion_target");
	const functions = source.statements
		.filter(ts.isFunctionDeclaration)
		.filter((fn) => fn.name && targets.has(fn.name.text));
	assert.equal(functions.length, targets.size, "target_not_found");
	const sites = prediction.ranked
		.filter((s) => s.file === plan.fromFile && s.group === "production" && s.kind === "call")
		.map((s) => {
			const offset = source.getPositionOfLineAndCharacter(s.line - 1, s.column - 1);
			const fn = functions.find((f) => f.body && f.body.pos <= offset && offset < f.body.end);
			const member = s.members[0] ?? s.exportName;
			const callee = [s.localName, ...s.members].join(".");
			assert(source.text.startsWith(`${callee}(`, offset), "call_position");
			return { member, site: s.evidenceRef, line: s.line, column: s.column, owner: fn?.name?.text ?? null };
		});
	for (const target of targets)
		assert(
			sites.some((s) => s.owner === target),
			"target_without_calls",
		);
	return { file, names: cases.map((c) => c.fullName), fullName: matches[0].fullName, sites };
}

function jestEvidence(p: Prepared, r: Receipt, selected: ReturnType<typeof jestSelection>) {
	const row = r.rows.find((v) => v.phase === "test");
	assert(row && !row.exit);
	const lines = row.text.split("\n").filter((l) => l.startsWith("RESULT "));
	assert.equal(lines.length, 1, "jest_result_count");
	const { results, coverage }: JestResult = JSON.parse(lines[0].slice(7));
	assert(results.length === 1 && results[0].name === `/case/${selected.file}`, "jest_file");
	const expected = selected.names.map((n) => [n, n === selected.fullName ? "passed" : "pending"]);
	assert.deepEqual(results[0].tests, expected, "jest_selection");
	assert(coverage && coverage.file === `/case/${p.plan.fromFile}`, "coverage_file");
	const calls = selected.sites.map((s) => {
		// Istanbul uses zero-based columns. Never credit an enclosing branch for the inner statement.
		const spans = Object.entries(coverage.spans).filter(
			([, span]) =>
				span.start.line === s.line &&
				span.start.column < s.column &&
				(span.end.line > s.line ||
					(span.end.line === s.line && span.end.column !== null && span.end.column >= s.column)),
		);
		assert.equal(spans.length, 1, "ambiguous_statement");
		const [statement, span] = spans[0];
		const hits = coverage.counts[statement];
		assert(Number.isSafeInteger(hits) && hits >= 0, "invalid_hits");
		if (s.owner) assert(span.start.column === s.column - 1 && hits > 0, "asserted_path_uncovered");
		return { ...s, statement, statementHits: hits };
	});
	return { kind: "jest" as const, fullName: selected.fullName, executed: 1, skipped: expected.length - 1, calls };
}

type LintFile = {
	filePath: string;
	source?: string;
	errorCount: number;
	messages: { severity: number; ruleId: string | null; line: number; column: number; message: string }[];
};

function lintEvidence({ plan }: Prepared, receipt: Receipt) {
	const row = receipt.rows.find((r) => r.phase === "lint");
	assert(row);
	if (!row.text.trimStart().startsWith("[")) {
		assert(row.exit, "missing_lint_output");
		return {
			kind: "lint" as const,
			exit: row.exit,
			checkedFiles: null,
			errors: null,
			diagnostic: row.text.slice(0, 250),
		};
	}
	const files: LintFile[] = JSON.parse(row.text);
	const expected = Object.keys(plan.sources).filter((f) => posix.matchesGlob(f, plan.commands.lint[1]));
	assert(expected.length, "empty_lint_scope");
	assert.deepEqual(files.map((f) => f.filePath).sort(), expected.map((f) => `/case/${f}`).sort(), "lint_scope");
	let errors = 0;
	let diagnostic: string | null = null;
	for (const file of files) {
		const path = file.filePath.slice("/case/".length);
		if (file.source !== undefined) assert.equal(file.source, plan.sources[path], "lint_source");
		const failures = file.messages.filter((m) => m.severity === 2);
		assert.equal(file.errorCount, failures.length, "lint_count");
		errors += failures.length;
		const first = failures[0];
		if (first) diagnostic ??= `${path}:${first.line}:${first.column} ${first.ruleId ?? first.message}`;
	}
	assert(!errors || row.exit, "lint_exit");
	return { kind: "lint" as const, exit: row.exit, checkedFiles: files.length, errors, diagnostic };
}

function moduleEvidence(p: Prepared, receipt: Receipt, observation: Observation) {
	const phases = new Map(receipt.rows.map((r) => [r.phase, r]));
	const test = phases.get("test");
	assert(test);
	const cases = [...test.text.matchAll(/^(not )?ok \d+ - (.+)$/gm)].map((m) => m[2]);
	const file = p.plan.commands.test.at(-1);
	assert(file);
	if (observation.state === "pass") {
		const pattern = new RegExp(p.plan.commands.test[1].slice("--test-name-pattern=".length));
		const unit = ts.createSourceFile(file, p.plan.sources[file], ts.ScriptTarget.Latest, true);
		const names = testCases(unit).map((c) => c.fullName);
		const expected = names.map((n) => (pattern.test(n) ? n : `${n} # SKIP test name does not match pattern`));
		assert.deepEqual(cases, expected, "tap_cases");
		const passed = cases.filter((c) => !c.includes(" # SKIP"));
		assert(passed.length === 1 && !/^not ok /m.test(test.text) && /^# pass 1$/m.test(test.text), "tap_selection");
		assert(/^# fail 0$/m.test(test.text) && test.text.includes(`# skipped ${cases.length - 1}\n`), "tap_counts");
		return { kind: "esm" as const, executed: passed.length, skipped: cases.length - 1, fullName: passed[0] };
	}
	const site = p.prediction.ranked.find((s) => s.evidenceRef === observation.binding);
	assert(site && site.kind === "import" && site.group === "production", "missing_import");
	const source = p.plan.sources[site.file].split(/\r?\n/)[site.line - 1];
	const message = `SyntaxError: The requested module '${site.entry}' does not provide an export named '${site.exportName}'`;
	const diagnostic = [
		`file:///case/${site.file}:${site.line}`,
		source,
		" ".repeat(site.column - 1) + "^".repeat(site.localName.length),
		message,
	];
	for (const phase of ["load", "call", "test"]) {
		const row = phases.get(phase);
		assert(row?.exit === 1, "inconsistent_load");
		const lines = row.text.split(/\r?\n/);
		const actual = phase === "test" ? lines.slice(1, 5).map((l) => l.replace(/^# /, "")) : lines.slice(0, 4);
		assert.deepEqual(actual, diagnostic, "load_diagnostic");
	}
	assert.deepEqual(cases, [`/case/${file}`], "unexpected_test_case");
	assert(
		/^not ok 1 - /m.test(test.text) && /^# pass 0$/m.test(test.text) && /^# fail 1$/m.test(test.text),
		"tap_load",
	);
	if (observation.probe) {
		const probe = phases.get("probe")?.text.split(/\r?\n/);
		assert(probe);
		const line = Number(probe[0].match(/^file:\/\/\/case\/\[eval\d+\]:(\d+)$/)?.[1]);
		const command = p.plan.commands.probe.at(-1);
		assert(command && probe[1] === command.split("\n")[line - 1], "probe_source");
		assert.equal(probe[3], message, "independent_probe");
	}
	return {
		kind: "load" as const,
		binding: site.evidenceRef,
		executed: 0,
		probe: observation.probe ?? false,
		diagnostic: message,
	};
}
