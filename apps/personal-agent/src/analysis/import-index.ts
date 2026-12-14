// Parse only the supplied TypeScript text. The compiler cannot resolve modules or open project files.
import { isBuiltin } from "node:module";
import { compile, int, lit, obj, type Static, str } from "@earendil-works/pi-schema";
import ts from "typescript";
import { packageNameSchema } from "../tools/protocol.ts";

export const namedImport = obj({
	kind: lit("named"),
	file: str(),
	line: int({ minimum: 1 }),
	column: int({ minimum: 1 }),
	packageName: packageNameSchema,
	importPath: str(),
	exportName: str(),
	localName: str(),
	evidenceRef: str(),
});
export type NamedImport = Static<typeof namedImport>;
export type ImportIndex = {
	imports: NamedImport[];
	gaps: { reason: string; importPath?: string; exportName?: string }[];
	filesScanned: number;
	filesSkipped: number;
	collectedAt: string;
};

const packageValidator = compile(packageNameSchema);

export function packageOf(path: string) {
	if (isBuiltin(path)) return;
	const parts = path.split("/");
	const name = path.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
	if (!packageValidator.check(name)) return;
	return name;
}

export function indexFile(file: string, source: string, ref: string, index: ImportIndex) {
	// Use the public syntactic diagnostics API. The compiler host never falls back to ts.sys.
	const unit = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
	const program = ts.createProgram(
		[file],
		{ noLib: true, noResolve: true, types: [] },
		{
			getSourceFile: (name) => (name === file ? unit : undefined),
			fileExists: (name) => name === file,
			readFile: (name) => (name === file ? source : undefined),
			getDefaultLibFileName: () => "",
			getCurrentDirectory: () => "/",
			getCanonicalFileName: (name) => name,
			getNewLine: () => "\n",
			useCaseSensitiveFileNames: () => true,
			writeFile: () => {},
		},
	);
	if (program.getSyntacticDiagnostics(unit).length) {
		index.gaps.push({ reason: "syntax_error" });
		index.filesSkipped++;
		return;
	}
	function gap(reason: string, specifier: ts.Node | undefined) {
		if (!specifier || !ts.isStringLiteralLike(specifier)) index.gaps.push({ reason });
		else if (packageOf(specifier.text)) index.gaps.push({ reason, importPath: specifier.text });
	}
	function visit(node: ts.Node) {
		if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
			const importPath = node.moduleSpecifier.text;
			const packageName = packageOf(importPath);
			const clause = node.importClause;
			if (!packageName || !clause) return;
			if (clause.name) gap("default_import", node.moduleSpecifier);
			const bindings = clause.namedBindings;
			if (!bindings) return;
			if (ts.isNamespaceImport(bindings)) return gap("namespace_import", node.moduleSpecifier);
			for (const specifier of bindings.elements) {
				const exported = specifier.propertyName ?? specifier.name;
				const exportName = exported.text;
				if (unit.isDeclarationFile || clause.phaseModifier === ts.SyntaxKind.TypeKeyword || specifier.isTypeOnly) {
					index.gaps.push({ reason: "type_import", importPath, exportName });
					continue;
				}
				const pos = unit.getLineAndCharacterOfPosition(exported.getStart(unit));
				const line = pos.line + 1,
					column = pos.character + 1;
				index.imports.push({
					kind: "named",
					file,
					line,
					column,
					packageName,
					importPath,
					exportName,
					localName: specifier.name.text,
					evidenceRef: `${ref}/${file}#L${line}C${column}`,
				});
			}
		} else if (ts.isExportDeclaration(node) && node.moduleSpecifier) gap("reexport", node.moduleSpecifier);
		else if (ts.isCallExpression(node)) {
			if (node.expression.kind === ts.SyntaxKind.ImportKeyword) gap("dynamic_import", node.arguments[0]);
			if (ts.isIdentifier(node.expression) && node.expression.text === "require") gap("require", node.arguments[0]);
		} else if (ts.isExternalModuleReference(node)) gap("require", node.expression);
		else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
			gap("type_import", node.argument.literal);
		ts.forEachChild(node, visit);
	}
	visit(unit);
	index.filesScanned++;
}
