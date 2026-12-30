// Shared offline actions on frozen source text. No module resolution, execution or network.
import assert from "node:assert/strict";
import ts from "typescript";
import { type Client, type Location, locationId, type rank } from "../analysis/call-index.ts";
import { frozenProgram, position } from "../analysis/frozen-program.ts";
import { packageOf } from "../analysis/import-index.ts";

type Ranked = ReturnType<typeof rank>["ranked"];
type Rules = { pool: Ranked; bodies: string[] };

// Work backwards from the callee. Deliberately do not import the AI reviewer's hint extractor.
export function commonCalls(name: string, client: Client) {
	const { units, program } = frozenProgram(client.files.filter((f) => !f.file.endsWith(".json")));
	const checker = program.getTypeChecker();
	const calls: Location[] = [];
	const loads = new Set<string>();
	for (const [file, unit] of units) {
		if (program.getSyntacticDiagnostics(unit).length || unit.isDeclarationFile) continue;
		const group = /(^|\/)(__tests__|tests?|spec)(\/|$)|\.(test|spec)\./i.test(file)
			? "test"
			: /(^|\/)(\.[^/]+|[^/]*\.config)\.[cm]?[jt]sx?$/i.test(file)
				? "config"
				: "production";
		function literal(expr: ts.Expression) {
			if (!ts.isCallExpression(expr) || expr.arguments.length !== 1 || !ts.isIdentifier(expr.expression)) return;
			if (expr.expression.text !== "require" || checker.getSymbolAtLocation(expr.expression)?.declarations?.length)
				return;
			const argument = expr.arguments[0];
			if (ts.isStringLiteral(argument) && packageOf(argument.text) === name) return argument.text;
		}
		function inspect(node: ts.CallExpression) {
			const load = literal(node);
			if (load && group === "production") loads.add(load);
			let target = node.expression;
			const members: string[] = [];
			while (ts.isPropertyAccessExpression(target)) {
				members.unshift(target.name.text);
				target = target.expression;
			}
			if (!ts.isIdentifier(target)) return;
			// JavaScript CommonJS aliases may lack valueDeclaration. Reject ambiguous bindings.
			const declarations = checker.getSymbolAtLocation(target)?.declarations;
			const binding = declarations?.length === 1 ? declarations[0] : undefined;
			if (!binding || binding.getSourceFile() !== unit) return;
			const declaration = ts.isBindingElement(binding) ? binding.parent.parent : binding;
			if (
				!ts.isVariableDeclaration(declaration) ||
				!declaration.initializer ||
				!ts.isVariableDeclarationList(declaration.parent) ||
				!(declaration.parent.flags & ts.NodeFlags.Const)
			)
				return;
			const entry = literal(declaration.initializer);
			if (!entry) return;
			let exportName = "*";
			if (ts.isBindingElement(binding)) {
				const key = binding.propertyName ?? binding.name;
				if (binding.dotDotDotToken || !ts.isObjectBindingPattern(binding.parent) || !ts.isIdentifier(key)) return;
				exportName = key.text;
			} else if (!ts.isIdentifier(declaration.name)) return;
			const point = position(unit, node);
			const evidenceRef = `${client.snapshot}/${file}#L${point.line}C${point.column}`;
			calls.push({
				...point,
				id: locationId(name, evidenceRef, "call"),
				kind: "call",
				entry,
				mode: "require",
				localName: target.text,
				exportName,
				members,
				snapshot: client.snapshot,
				group,
				evidenceRef,
			});
		}
		function visit(node: ts.Node) {
			if (ts.isCallExpression(node)) inspect(node);
			ts.forEachChild(node, visit);
		}
		visit(unit);
	}
	return { calls, loads };
}

export function reorder({ pool, bodies }: Rules) {
	const start = performance.now();
	const words = new Set(bodies.flatMap((body) => body.match(/[a-zA-Z_$][\w$]*/g) ?? []));
	const tier = (p: Ranked[number]) => (p.risk ? 0 : words.has(p.members[0] ?? p.exportName) ? 1 : 2);
	const ids = [...pool].sort((a, b) => tier(a) - tier(b)).map((p) => p.id);
	assert.equal(new Set(ids).size, pool.length);
	return { ids, ms: performance.now() - start };
}
