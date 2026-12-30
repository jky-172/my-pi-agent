// Compiler services can only see the explicitly supplied files. No resolution, config loading or emit.
import ts from "typescript";

export function frozenProgram(files: { file: string; source: string }[]) {
	const units = new Map(
		files.map(({ file, source }) => [file, ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)]),
	);
	const program = ts.createProgram(
		[...units.keys()],
		{
			noLib: true,
			noResolve: true,
			types: [],
			allowJs: true,
			jsx: ts.JsxEmit.Preserve,
			noEmit: true,
		},
		{
			getSourceFile: (name) => units.get(name),
			fileExists: (name) => units.has(name),
			readFile: (name) => units.get(name)?.text,
			getDefaultLibFileName: () => "",
			getCurrentDirectory: () => "/",
			getCanonicalFileName: (name) => name,
			getNewLine: () => "\n",
			useCaseSensitiveFileNames: () => true,
			writeFile: () => {
				throw new Error("emit_denied");
			},
		},
	);
	return { program, units };
}

export function position(unit: ts.SourceFile, node: ts.Node) {
	const p = unit.getLineAndCharacterOfPosition(node.getStart(unit));
	return { file: unit.fileName, line: p.line + 1, column: p.character + 1 };
}
