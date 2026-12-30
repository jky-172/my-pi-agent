// Triage hints for a human queue. No policy, ranking, model, or reference data.
import { createInterface } from "node:readline";
import ts from "typescript";

type Project = { name: string; files: { file: string; source: string }[] };
type Kind = "call" | "argument" | "shadow" | "alias" | "construct" | "load";
type Hint = { file: string; line: number; kind: Kind; mode: "require" | "import" };

export function hints({ name, files }: Project) {
	const evidence = new Map<Kind, Hint>();
	let gaps = 0;
	for (const { file, source } of files) {
		if (
			!source.includes(name) ||
			file.endsWith(".d.ts") ||
			/(^|\/)(__tests__|tests?|spec|examples?|fixtures?|vendor|dist|coverage|node_modules|build)\/|[/.](test|spec|min)\./i.test(
				file,
			)
		)
			continue;
		if (source.length > 500000) {
			gaps++;
			continue;
		}
		const unit = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
		const bindings = new Map<string, "require" | "import">();
		function note(node: ts.Node, kind: Kind, mode: Hint["mode"]) {
			if (!evidence.has(kind) || evidence.get(kind)?.mode === "import")
				evidence.set(kind, {
					file,
					line: unit.getLineAndCharacterOfPosition(node.getStart(unit)).line + 1,
					kind,
					mode,
				});
		}
		function literal(n: ts.Node | undefined) {
			return n && ts.isStringLiteral(n) && (n.text === name || n.text.startsWith(`${name}/`));
		}
		function load(n: ts.Node) {
			return (
				ts.isCallExpression(n) &&
				ts.isIdentifier(n.expression) &&
				n.expression.text === "require" &&
				n.arguments.length === 1 &&
				literal(n.arguments[0])
			);
		}
		function imports(n: ts.Node) {
			if (load(n)) {
				note(n, "load", "require");
				const decl = n.parent;
				if (ts.isVariableDeclaration(decl)) {
					if (ts.isIdentifier(decl.name)) bindings.set(decl.name.text, "require");
					else if (ts.isObjectBindingPattern(decl.name))
						for (const el of decl.name.elements)
							if (ts.isIdentifier(el.name)) bindings.set(el.name.text, "require");
				}
			}
			if (ts.isImportDeclaration(n) && literal(n.moduleSpecifier) && !n.importClause?.isTypeOnly) {
				note(n, "load", "import");
				const c = n.importClause,
					b = c?.namedBindings;
				if (c?.name) bindings.set(c.name.text, "import");
				if (b && ts.isNamespaceImport(b)) bindings.set(b.name.text, "import");
				if (b && ts.isNamedImports(b))
					for (const el of b.elements) if (!el.isTypeOnly) bindings.set(el.name.text, "import");
			}
			ts.forEachChild(n, imports);
		}
		imports(unit);
		if (!bindings.size) continue;
		function walk(n: ts.Node) {
			if (ts.isIdentifier(n)) {
				const mode = bindings.get(n.text);
				if (mode && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
					let target: ts.Node = n;
					while (ts.isPropertyAccessExpression(target.parent) && target.parent.expression === target)
						target = target.parent;
					const p = target.parent;
					if (ts.isCallExpression(p) && p.expression === target) note(target, "call", mode);
					else if (ts.isCallExpression(p) && p.arguments.some((a) => a === target)) note(target, "argument", mode);
					else if (ts.isParameter(p) && p.name === n) note(n, "shadow", mode);
					else if (ts.isNewExpression(p) && p.expression === target) note(target, "construct", mode);
					else if (
						(ts.isVariableDeclaration(p) && p.initializer === target) ||
						ts.isReturnStatement(p) ||
						ts.isExportAssignment(p)
					)
						note(target, "alias", mode);
				}
			}
			ts.forEachChild(n, walk);
		}
		walk(unit);
	}
	// Deliberately do not resolve bindings here. Reviewers must settle shadowing and references.
	const hint =
		evidence.has("call") && !evidence.has("shadow")
			? "positive"
			: evidence.size > 1
				? "boundary"
				: evidence.has("load")
					? "negative"
					: "unassigned";
	return { hint, gaps, evidence: [...evidence.values()] };
}

if (import.meta.main) {
	const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
	for await (const line of lines) console.log(JSON.stringify(hints(JSON.parse(line))));
}
