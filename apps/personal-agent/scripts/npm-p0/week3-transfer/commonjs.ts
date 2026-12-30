// Extend only the evidence projection. A direct require binding denotes module.exports, never an ESM default.
import ts from "typescript";
import { type Location, locationId } from "../../../src/analysis/call-index.ts";
import { frozenProgram, position } from "../../../src/analysis/frozen-program.ts";

export function commonJs(entry: string, snapshot: string, files: { file: string; source: string }[]) {
	const { program, units } = frozenProgram(files);
	const checker = program.getTypeChecker();
	const locations: Location[] = [];
	for (const [file, unit] of units) {
		if (program.getSyntacticDiagnostics(unit).length) continue;
		const bindings = new Map<ts.Symbol, string>();
		function record(node: ts.Node, localName: string, kind: Location["kind"], members: string[]) {
			const site = position(unit, node);
			const evidenceRef = `${snapshot}/${file}#L${site.line}C${site.column}`;
			locations.push({
				...site,
				entry,
				snapshot,
				evidenceRef,
				id: locationId(entry, evidenceRef, kind),
				mode: "require",
				kind,
				localName,
				exportName: "module.exports",
				members,
				group: /(^|\/)(__tests__|tests?|spec)(\/|$)|\.(test|spec)\./i.test(file) ? "test" : "production",
			});
		}
		for (const statement of unit.statements) {
			if (!ts.isVariableStatement(statement)) continue;
			for (const { name, initializer: init } of statement.declarationList.declarations) {
				if (
					!ts.isIdentifier(name) ||
					!init ||
					!ts.isCallExpression(init) ||
					!ts.isIdentifier(init.expression) ||
					init.expression.text !== "require" ||
					checker.getSymbolAtLocation(init.expression)?.declarations?.length ||
					init.arguments.length !== 1 ||
					!ts.isStringLiteral(init.arguments[0]) ||
					init.arguments[0].text !== entry
				)
					continue;
				const symbol = checker.getSymbolAtLocation(name);
				if (!symbol || symbol.declarations?.length !== 1) continue;
				bindings.set(symbol, name.text);
				record(name, name.text, "import", []);
			}
		}
		function visit(node: ts.Node) {
			if (ts.isIdentifier(node)) {
				const symbol = checker.getSymbolAtLocation(node);
				const name = symbol && bindings.get(symbol);
				if (name) {
					const parent = node.parent;
					if (ts.isCallExpression(parent) && parent.expression === node) record(node, name, "call", []);
					if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
						const members = [parent.name.text];
						record(parent.name, name, "member", members);
						if (ts.isCallExpression(parent.parent) && parent.parent.expression === parent)
							record(node, name, "call", members);
					}
				}
			}
			ts.forEachChild(node, visit);
		}
		visit(unit);
	}
	return locations;
}
