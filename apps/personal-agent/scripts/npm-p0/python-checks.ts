// Reconstruct setup-python's selected Jest table, short-circuit coverage and separate tsc comparison.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import { frozenProgram, position } from "../../src/analysis/frozen-program.ts";
import { order, type Prepared } from "./ab-plan.ts";
import { type Observation, report } from "./ab-result.ts";
import type { Receipt } from "./ab-session.ts";
import { hash } from "./projects.ts";

type Span = { start: { line: number; column: number }; end: { line: number; column: number | null } };
type JestResult = {
	results: { name: string; tests: [string, string][] }[];
	coverage:
		| false
		| {
				file: string;
				spans: Record<string, Span>;
				counts: Record<string, number>;
				branches: Record<string, { type: string; loc: Span; locations: Span[] }>;
				hits: Record<string, number[]>;
		  };
};
type Diagnostic = { location: string | null; code: number; message: string };
const testFile = "__tests__/utils.test.ts";
const sourceFile = "src/utils.ts";
const suite = "validateVersion";

/** Reuse the paired judge for runtime checks. Compiler errors have a separate baseline and never count as Jest failures. */
export function pythonChecks(p: Prepared, receipts: Receipt[]) {
	const { plan, prediction } = p;
	assert(prediction.task === "close-setup-python" && plan.projectId === "setup-python", "project_binding");
	assert(prediction.check === "jest" && plan.fromFile === sourceFile && plan.package === "semver", "check_binding");
	assert.deepEqual(
		receipts.map((r) => r.label),
		order,
		"round_order",
	);
	assert.deepEqual(Object.keys(plan.commands), ["install", "tree", "test", "typecheck"], "phase_order");
	assert.equal(plan.commands.test[0], "-e", "jest_command");
	assert.deepEqual(
		plan.commands.typecheck,
		["node_modules/typescript/bin/tsc", "--noEmit", "--pretty", "false"],
		"typecheck_command",
	);
	assert.deepEqual(
		plan.commands.test.slice(2),
		[
			"node_modules/jest/bin/jest.js",
			"--runInBand",
			"--runTestsByPath",
			testFile,
			"-t",
			"^validateVersion ",
			"--coverage",
			"--coverageReporters=json",
			"--coverageDirectory=/tmp/coverage",
			"--json",
			"--outputFile=/tmp/jest.json",
		],
		"jest_command",
	);
	const { task, runs: observed, execution } = report(p, receipts);
	const { expected, spans, ...selection } = select(p);
	const runs = receipts.map((r, i) => {
		const test = r.rows.find((v) => v.phase === "test");
		const measured = test?.exit === 0 ? coverage(test.text, expected, spans, selection.cases) : null;
		const tsc = r.rows.find((v) => v.phase === "typecheck");
		return {
			...observed[i],
			site: selection.site,
			statementHits: measured?.statementHits ?? null,
			branchHits: measured?.branchHits ?? null,
			typecheck: tsc ? diagnostics(tsc.exit, tsc.text) : null,
		};
	});
	const compiler = p.left.tree["node_modules/typescript"].version;
	assert.equal(p.right.tree["node_modules/typescript"].version, compiler, "compiler_changed");
	const config = plan.sides.A.files["tsconfig.json"];
	assert(config && config === plan.sides.B.files["tsconfig.json"], "config_changed");
	const [a, b, c, d] = runs.map((r) => r.typecheck);
	const installed = observed.every(
		(r: Observation) =>
			r.state === "pass" || r.reason === "missing_related_assertion" || r.reason === "no_jest_result",
	);
	const stable = installed && a?.diagnostics && b?.diagnostics && isDeepStrictEqual(a, c) && isDeepStrictEqual(b, d);
	const typecheck = {
		compiler,
		config,
		status: stable ? ("compared" as const) : ("unknown" as const),
		baseline: stable ? a.diagnostics : null,
		addedDiagnostics: stable
			? b.diagnostics.filter((issue) => !a.diagnostics.some((old) => isDeepStrictEqual(old, issue)))
			: null,
	};
	return { task, selection, runs, execution, typecheck };
}

function select({ plan, prediction }: Prepared) {
	const { program, units } = frozenProgram(
		[testFile, sourceFile].map((file) => {
			const source = plan.sources[file];
			for (const side of Object.values(plan.sides)) assert.equal(hash(source), side.files[file], "source_digest");
			return { file, source };
		}),
	);
	const test = units.get(testFile);
	const source = units.get(sourceFile);
	assert(test && source);
	const tests = testTable(test, program.getTypeChecker());
	const functions = source.statements.filter(ts.isFunctionDeclaration);
	const statement = functions.find((fn) => fn.name?.text === suite)?.body?.statements[0];
	const nightly = functions.find((fn) => fn.name?.text === "isNightlyKeyword")?.body?.statements[0];
	assert.equal(nightly?.getText(), "return pypyVersion === 'nightly';", "nightly_condition");
	assert(
		statement &&
			ts.isReturnStatement(statement) &&
			statement.expression &&
			ts.isBinaryExpression(statement.expression),
	);
	const { left, right, operatorToken } = statement.expression;
	assert.equal(operatorToken.kind, ts.SyntaxKind.BarBarToken);
	assert.equal(left.getText(), "isNightlyKeyword(version)");
	assert(ts.isCallExpression(right) && right.getText() === "Boolean(semver.validRange(version))");
	const call = position(source, right.arguments[0]);
	const sites = prediction.ranked.filter(
		(s) =>
			s.kind === "call" &&
			s.group === "production" &&
			s.file === sourceFile &&
			s.line === call.line &&
			s.column === call.column &&
			s.entry === "semver" &&
			s.members[0] === "validRange",
	);
	assert.equal(sites.length, 1, "call_binding");
	// Istanbul numbers lines from one and columns from zero, with exclusive end positions.
	const point = (offset: number) => {
		const { line, character } = source.getLineAndCharacterOfPosition(offset);
		return { line: line + 1, column: character };
	};
	const span = (node: ts.Node) => ({ start: point(node.getStart()), end: point(node.getEnd()) });
	return {
		...tests,
		spans: { statement: span(statement), condition: span(statement.expression), operands: [span(left), span(right)] },
		site: sites[0].evidenceRef,
		call,
		statement: position(source, statement),
		left: position(source, left),
		right: position(source, right),
	};
}

// Expand all rows from the original suite, including duplicate titles for unselected function tables.
function testTable(test: ts.SourceFile, checker: ts.TypeChecker) {
	const expected: [string, string][] = [];
	const cases: { fullName: string; input: string; expected: boolean; line: number }[] = [];
	const assertions: ReturnType<typeof position>[] = [];
	function visit(node: ts.Node, group: string) {
		if (ts.isCallExpression(node)) {
			const [title, body] = node.arguments;
			if (ts.isIdentifier(node.expression) && node.expression.text === "describe") {
				assert(ts.isStringLiteral(title) && body);
				visit(body, title.text);
				return;
			}
			if (ts.isIdentifier(node.expression) && node.expression.text === "it") {
				assert(ts.isStringLiteral(title) && group !== suite);
				expected.push([`${group} ${title.text}`, "pending"]);
				return;
			}
			if (ts.isCallExpression(node.expression) && node.expression.expression.getText() === "it.each") {
				const table = node.expression.arguments[0];
				assert(ts.isArrayLiteralExpression(table) && ts.isStringLiteral(title));
				if (group === suite) {
					assert.equal(title.text, "%s -> %s");
					assertions.push(assertionPosition(body, checker));
				}
				for (const row of table.elements) {
					if (ts.isIdentifier(row)) {
						assert(group !== suite && !title.text.includes("%"));
						expected.push([`${group} ${title.text}`, "pending"]);
						continue;
					}
					assert(ts.isArrayLiteralExpression(row) && row.elements.length === 2);
					const [input, value] = row.elements;
					assert(
						ts.isStringLiteral(input) &&
							(value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword),
					);
					const result = value.kind === ts.SyntaxKind.TrueKeyword;
					const fullName = `${group} ${title.text.replace("%s", input.text).replace("%s", String(result))}`;
					expected.push([fullName, group === suite ? "passed" : "pending"]);
					if (group === suite)
						cases.push({
							fullName,
							input: input.text,
							expected: result,
							line: position(test, row).line,
						});
				}
				return;
			}
		}
		ts.forEachChild(node, (child) => visit(child, group));
	}
	visit(test, "");
	assert(assertions.length === 1 && cases.length === 10, "missing_table");
	return { file: testFile, suite, cases, assertion: assertions[0], expected };
}

function assertionPosition(body: ts.Expression, checker: ts.TypeChecker) {
	assert(ts.isArrowFunction(body) && ts.isBlock(body.body) && body.body.statements.length === 1);
	assert.deepEqual(
		body.parameters.map((p) => p.getText()),
		["input", "expected"],
	);
	const statement = body.body.statements[0];
	assert.equal(statement.getText(), "expect(validateVersion(input)).toEqual(expected);", "assertion_changed");
	assert(ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression));
	const matcher = statement.expression.expression;
	assert(ts.isPropertyAccessExpression(matcher) && ts.isCallExpression(matcher.expression));
	const actual = matcher.expression.arguments[0];
	assert(ts.isCallExpression(actual));
	const binding = checker.getSymbolAtLocation(actual.expression)?.declarations?.[0];
	assert(binding && ts.isImportSpecifier(binding) && !binding.propertyName);
	assert.equal(binding.parent.parent.parent.moduleSpecifier.getText(), "'../src/utils'", "assertion_binding");
	return position(statement.getSourceFile(), statement);
}

function coverage(
	text: string,
	expected: [string, string][],
	spans: ReturnType<typeof select>["spans"],
	cases: ReturnType<typeof testTable>["cases"],
) {
	const lines = text.split("\n").filter((l) => l.startsWith("RESULT "));
	assert.equal(lines.length, 1, "jest_result_count");
	const { results, coverage: c }: JestResult = JSON.parse(lines[0].slice(7));
	assert.deepEqual(results, [{ name: `/case/${testFile}`, tests: expected }], "jest_selection");
	assert(c && c.file === `/case/${sourceFile}`, "coverage_file");
	const statements = Object.entries(c.spans).filter(([, s]) => isDeepStrictEqual(s, spans.statement));
	const branches = Object.entries(c.branches).filter(
		([, b]) =>
			b.type === "binary-expr" &&
			isDeepStrictEqual(b.loc, spans.condition) &&
			isDeepStrictEqual(b.locations, spans.operands),
	);
	assert.equal(statements.length, 1, "statement_binding");
	assert.equal(branches.length, 1, "branch_binding");
	const statementHits = c.counts[statements[0][0]];
	const branchHits = c.hits[branches[0][0]];
	assert.equal(statementHits, cases.length, "statement_hits");
	assert.deepEqual(branchHits, [statementHits, cases.filter((row) => row.input !== "nightly").length], "branch_hits");
	return { statementHits, branchHits };
}

function diagnostics(exit: number, text: string) {
	const entries: Diagnostic[] = [];
	for (const line of text.trimEnd().split(/\r?\n/)) {
		if (!line) continue;
		const m = line.match(/^(?:(.+\(\d+,\d+\)): )?error TS(\d+): (.+)$/);
		const previous = entries.at(-1);
		if (m) entries.push({ location: m[1] ?? null, code: Number(m[2]), message: m[3] });
		else if (previous && /^\s/.test(line)) previous.message += `\n${line}`;
		else return { exit, diagnostics: null };
	}
	if (exit && !entries.length) return { exit, diagnostics: null };
	assert(exit || !entries.length, "compiler_exit");
	return { exit, diagnostics: entries };
}
