// Extract review hints from lexical bindings without executing or resolving client modules.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { frozenProgram, position } from "../../../src/analysis/frozen-program.ts";
import type { Answer } from "../week3-closeout/review.ts";
import { roster } from "../week3-closeout/roster.ts";

type Source = { caseId: string; package: string; snapshot: string; files: { file: string; source: string }[] };
type Binding = { entry: string; exportName: string; alias: string };

export function locations(src: Source) {
	const { program, units } = frozenProgram(src.files.filter((f) => !f.file.endsWith(".json")));
	const checker = program.getTypeChecker();
	const sites: Answer["sites"] = [];
	const gaps = new Set<string>();
	for (const [file, unit] of units) {
		if (program.getSyntacticDiagnostics(unit).length) gaps.add(`syntax:${file}`);
		const scope = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\./.test(file)
			? "test"
			: /(config\.|^scripts\/|^\.)/.test(file)
				? "config"
				: "production";
		const map = new Map<ts.Symbol, Binding>();
		function bind(entry: string, name: ts.Identifier, original: string, at: ts.Node) {
			if (entry !== src.package && !entry.startsWith(`${src.package}/`)) return;
			const symbol = checker.getSymbolAtLocation(name);
			if (!symbol) {
				gaps.add("symbol");
				return;
			}
			const binding = { entry, alias: name.text, exportName: original };
			map.set(symbol, binding);
			sites.push({ ...position(unit, at), kind: "import", scope, ...binding, members: [] });
		}
		function register(node: ts.Node) {
			if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
				const clause = node.importClause,
					entry = node.moduleSpecifier.text;
				if (clause?.name) bind(entry, clause.name, "default", clause.name);
				const b = clause?.namedBindings;
				if (b && ts.isNamespaceImport(b)) bind(entry, b.name, "*", b.name);
				else if (b)
					for (const s of b.elements)
						bind(entry, s.name, (s.propertyName ?? s.name).text, s.propertyName ?? s.name);
			}
			if (ts.isVariableDeclaration(node) && node.initializer) {
				const init = node.initializer;
				if (
					ts.isCallExpression(init) &&
					ts.isIdentifier(init.expression) &&
					init.expression.text === "require" &&
					init.arguments.length === 1 &&
					ts.isStringLiteral(init.arguments[0])
				) {
					const entry = init.arguments[0].text;
					if (ts.isIdentifier(node.name)) bind(entry, node.name, "*", node.name);
					if (ts.isObjectBindingPattern(node.name))
						for (const e of node.name.elements)
							if (ts.isIdentifier(e.name))
								bind(entry, e.name, e.propertyName?.getText(unit) ?? e.name.text, e.propertyName ?? e.name);
				}
			}
			ts.forEachChild(node, register);
		}
		function visit(n: ts.Node) {
			if (ts.isIdentifier(n)) {
				const sym = checker.getSymbolAtLocation(n),
					b = sym && map.get(sym);
				if (
					b &&
					sym?.valueDeclaration !== n.parent &&
					!ts.isImportSpecifier(n.parent) &&
					!ts.isImportClause(n.parent) &&
					!ts.isNamespaceImport(n.parent)
				) {
					let expr: ts.Node = n;
					const members: string[] = [];
					while (ts.isPropertyAccessExpression(expr.parent) && expr.parent.expression === expr) {
						const prop = expr.parent;
						members.push(prop.name.text);
						sites.push({ ...b, scope, ...position(unit, prop.name), members: [...members], kind: "member" });
						expr = prop;
					}
					const outer = expr.parent;
					if (ts.isCallExpression(outer) && outer.expression === expr)
						sites.push({ ...b, scope, ...position(unit, outer), members, kind: "call" });
					else if (ts.isNewExpression(outer) && outer.expression === expr)
						gaps.add(`constructor:${file}:${position(unit, n).line}`);
					else if (
						ts.isElementAccessExpression(outer) ||
						ts.isVariableDeclaration(outer) ||
						ts.isPropertyAssignment(outer)
					)
						gaps.add(`indirect:${file}:${position(unit, n).line}`);
				}
			}
			ts.forEachChild(n, visit);
		}
		register(unit);
		visit(unit);
	}
	return { sites, gaps: [...gaps] };
}

if (import.meta.main) {
	const dir = join(import.meta.dirname, "../../../.artifacts/npm-p0/w3s-1");
	mkdirSync(join(dir, "sites"), { recursive: true });
	for (const c of roster().queue) {
		const src: Source = JSON.parse(readFileSync(join(dir, "text", `${c.id}.json`), "utf8"));
		assert(src.caseId === c.id && src.package === c.package && src.snapshot === c.sha);
		const result = locations(src);
		const dest = join(dir, "sites", `${c.id}.json`);
		if (existsSync(dest)) assert.deepEqual(JSON.parse(readFileSync(dest, "utf8")), result);
		else writeFileSync(dest, `${JSON.stringify(result)}\n`, { flag: "wx" });
	}
}
