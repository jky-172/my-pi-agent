// Compare frozen TypeScript call declarations and consumer diagnostics independently of runtime exports.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import ts from "typescript";
import { type Client, type Location, scanClient } from "./call-index.ts";
import { position } from "./frozen-program.ts";
import { packageOf } from "./import-index.ts";

type Files = ReadonlyMap<string, string>;
type DeclarationCache = { packages: ReadonlyMap<string, Files>; sha256: string };
type Problem = { file: string; line: number; column: number; code: number; message: string };
type Signature = { declaration: ts.SignatureDeclaration; text: string };
type Call = { signatures: Signature[]; start: number; end: number };
type Evidence = ReturnType<typeof position> & { packageName: string; signature: string };
type Coverage = { declarations: string[]; resolvedCalls: number; diagnosticCount: number };
type Environment = {
	packageName: string;
	companion: string;
	project: ts.ParsedCommandLine;
	sources: Files;
	common: Files;
	calls: Location[];
};
type Candidate = Pick<
	Location,
	"entry" | "exportName" | "members" | "id" | "evidenceRef" | "file" | "line" | "column"
> & {
	before: Evidence[];
	after: Evidence[];
	diagnostics: Problem[];
};
type Comparison = {
	pairedCalls: (Candidate & { changed: boolean })[];
	signatureChanges: number;
	addedDiagnostics: Problem[];
	sharedDeclarationErrors: Problem[];
};

const root = "/client/";
const modules = `${root}node_modules/`;
const configFile = `${root}tsconfig.json`;
const declaration = /\.d\.[cm]?ts$/;

/** Check the same consumer with each set of declarations. Neither a signature edit nor a type error proves runtime failure. */
export function comparePackageTypes(
	packageName: string,
	client: Client,
	before: Files,
	after: Files,
	declarations?: Files,
	cache?: DeclarationCache,
) {
	// The old text scanner also flags commented-out options. Parse the actual config below, retaining the original warning.
	const gaps = new Set(client.gaps.filter((gap) => gap !== "tsconfig_alias"));
	const sources = new Map(client.files.map(({ file, source }) => [root + file, source]));
	const config = sources.get(configFile);
	const candidates: Candidate[] = [];
	const addedDiagnostics: Problem[] = [];
	const result = {
		version: "ts-declarations-1",
		typescript: ts.version,
		packageName,
		snapshot: client.snapshot,
		...(cache && { declarationCacheSha256: cache.sha256, comparison: null as Comparison | null }),
		sourceGaps: client.gaps,
		configSha256: config ? createHash("sha256").update(config).digest("hex") : null,
		standardLibrarySha256: null as string | null,
		roots: [] as string[],
		before: null as Coverage | null,
		after: null as Coverage | null,
		candidates,
		addedDiagnostics,
	};
	const unknown = () => ({ ...result, status: "unknown" as const, gaps: [...gaps].sort() });
	if (!config) gaps.add("missing_tsconfig");
	const companion = `@types/${packageName.replace(/^@/, "").replace("/", "__")}`;
	if (declarations) {
		const metadata: unknown = JSON.parse(declarations.get("package.json") ?? "null");
		if (!metadata || typeof metadata !== "object" || !("name" in metadata) || metadata.name !== companion)
			gaps.add("invalid_companion_manifest");
	}
	for (const [side, files] of [
		["before", before],
		["after", after],
	] as const) {
		if (!files.has("package.json")) gaps.add(`${side}:missing_manifest`);
		if (!declarations && !Array.from(files.keys()).some((file) => declaration.test(file)))
			gaps.add(`${side}:missing_declarations`);
	}
	if (!config || gaps.size) return unknown();
	if (client.manifest) sources.set(`${root}package.json`, client.manifest);
	const parsed = parseConfig(sources, config, gaps);
	if (!parsed || gaps.size) return unknown();
	result.roots = parsed.fileNames.map((file) => file.slice(root.length));
	const libraries = compilerLibraries();
	result.standardLibrarySha256 = libraries.sha256;
	if (declarations) mount(libraries.files, companion, declarations);
	if (cache) {
		for (const [name, files] of cache.packages) {
			if (name === packageName || name === companion) {
				gaps.add("declaration_cache_conflict");
				return unknown();
			}
			mount(libraries.files, name, files);
		}
		parsed.options.types ??= [...cache.packages.keys()].filter((n) => n.startsWith("@types/")).map((n) => n.slice(7));
	}
	const calls = scanClient(packageName, client).locations.filter((l) => l.kind === "call");
	const env: Environment = { packageName, companion, project: parsed, sources, common: libraries.files, calls };
	const run = (files: Files, side: string) => checkSide(env, files, (gap) => gaps.add(`${side}:${gap}`));
	const a = run(before, "before");
	const b = run(after, "after");
	result.before = a.coverage;
	result.after = b.coverage;
	// Identical errors in shared, locked dependency declarations still block a project-wide verdict.
	// Retain a separate call and diagnostic comparison only if all imports resolved on both sides.
	const comparable =
		!gaps.size &&
		a.externalErrors.length === b.externalErrors.length &&
		a.externalErrors.every((issue, i) => sameProblem(issue, b.externalErrors[i]));
	for (const issue of a.externalErrors) gaps.add(`before:declaration:TS${issue.code}`);
	for (const issue of b.externalErrors) gaps.add(`after:declaration:TS${issue.code}`);
	if (!comparable || (gaps.size && !cache)) return unknown();
	const additions = b.diagnostics.filter((problem) => !a.diagnostics.some((old) => sameProblem(old, problem)));
	const pairedCalls: Comparison["pairedCalls"] = [];
	for (const { id, entry, exportName, members, file, line, column, evidenceRef } of calls) {
		const previous = a.sites.get(id);
		const current = b.sites.get(id);
		if (!previous || !current) continue;
		const changed = !sameSignatures(previous.signatures, current.signatures);
		if (!changed && !cache) continue;
		const candidate = {
			id,
			entry,
			exportName,
			members,
			evidenceRef,
			file,
			line,
			column,
			before: describe(previous),
			after: describe(current),
			// A diagnostic elsewhere in the same file is not evidence about this particular call.
			diagnostics: additions.filter((d) => {
				if (d.file !== file) return false;
				const offset = b.units.get(file)?.getPositionOfLineAndCharacter(d.line - 1, d.column - 1);
				return offset !== undefined && offset >= current.start && offset < current.end;
			}),
		};
		if (cache) pairedCalls.push({ ...candidate, changed });
		if (changed && !gaps.size) candidates.push(candidate);
	}
	if (cache)
		result.comparison = {
			pairedCalls,
			signatureChanges: pairedCalls.filter((c) => c.changed).length,
			addedDiagnostics: additions,
			sharedDeclarationErrors: a.externalErrors,
		};
	if (gaps.size) return unknown();
	for (const problem of additions) addedDiagnostics.push(problem);
	return { ...result, status: "compared" as const, gaps: [...gaps] };
}

function parseConfig(sources: Files, config: string, gaps: Set<string>) {
	const parsed = ts.parseConfigFileTextToJson(configFile, config);
	if (parsed.error) {
		gaps.add(`tsconfig:TS${parsed.error.code}`);
		return;
	}
	const data: unknown = parsed.config;
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		gaps.add("invalid_tsconfig");
		return;
	}
	const host: ts.ParseConfigHost = {
		useCaseSensitiveFileNames: true,
		readFile: (name) => sources.get(name),
		fileExists: (name) => sources.has(name),
		readDirectory(base, extensions, excludes, includes) {
			function matches(file: string, spec: string) {
				const pattern = posix.resolve(base, spec.replaceAll("\\", "/"));
				// TypeScript treats a bare directory as a recursive include.
				return (
					posix.matchesGlob(file, pattern) ||
					(!/[.*?]/.test(posix.basename(pattern)) && posix.matchesGlob(file, `${pattern}/**/*`))
				);
			}
			return [...sources.keys()]
				.filter(
					(file) =>
						extensions.some((ext) => file.endsWith(ext)) &&
						includes.some((pattern) => matches(file, pattern)) &&
						!excludes?.some((pattern) => matches(file, pattern)),
				)
				.sort();
		},
	};
	const project = ts.parseJsonConfigFileContent(data, host, root, { noEmit: true }, configFile);
	for (const error of project.errors) gaps.add(`tsconfig:TS${error.code}`);
	if (project.projectReferences?.length) gaps.add("project_references");
	if (project.options.paths || project.options.baseUrl || Object.hasOwn(data, "extends")) gaps.add("tsconfig_alias");
	if (project.options.noCheck || project.options.noResolve) gaps.add("checking_disabled");
	if (project.fileNames.some((file) => !sources.has(file))) gaps.add("missing_source");
	return project;
}

// Freeze the installed compiler's standard library once for both sides. No client string enters a disk path.
function compilerLibraries() {
	const folder = dirname(ts.getDefaultLibFilePath({}));
	const digest = createHash("sha256");
	const files = new Map<string, string>();
	for (const name of readdirSync(folder).sort()) {
		if (!/^lib(?:\.[a-z0-9]+)*\.d\.ts$/.test(name)) continue;
		const text = readFileSync(join(folder, name), "utf8");
		digest.update(name).update("\0").update(text).update("\0");
		files.set(`/compiler/${name}`, text);
	}
	return { files, sha256: digest.digest("hex") };
}

function mount(inputs: Map<string, string>, name: string, files: Files) {
	const prefix = `${modules}${name}/`;
	for (const [path, text] of files) {
		if (declaration.test(path) || posix.basename(path) === "package.json") inputs.set(prefix + path, text);
	}
}

function typeProgram({ packageName, project, sources, common }: Environment, files: Files) {
	const inputs = new Map([...sources, ...common]);
	mount(inputs, packageName, files);
	const host: ts.CompilerHost = {
		getSourceFile(name, options) {
			const text = inputs.get(name);
			return text === undefined ? undefined : ts.createSourceFile(name, text, options, true);
		},
		fileExists: (name) => inputs.has(name),
		readFile: (name) => inputs.get(name),
		getDefaultLibFileName: (options) => `/compiler/${ts.getDefaultLibFileName(options)}`,
		getCurrentDirectory: () => root,
		getCanonicalFileName: (name) => name,
		getNewLine: () => "\n",
		useCaseSensitiveFileNames: () => true,
		writeFile: () => {
			throw new Error("emit_denied");
		},
	};
	// Check package declarations even when the client skips library errors. Missing dependencies invalidate the comparison.
	return ts.createProgram(
		project.fileNames,
		{
			...project.options,
			noEmit: true,
			plugins: [],
			libReplacement: false,
			types: project.options.types ?? [],
			skipLibCheck: false,
			skipDefaultLibCheck: true,
		},
		host,
	);
}

function checkSide(env: Environment, files: Files, gap: (reason: string) => void) {
	const { packageName, sources, calls } = env;
	const fromTarget = (d: ts.Declaration) => {
		const path = d.getSourceFile().fileName;
		return path.startsWith(`${modules}${packageName}/`) || path.startsWith(`${modules}${env.companion}/`);
	};
	const program = typeProgram(env, files);
	for (const issue of [
		...program.getOptionsDiagnostics(),
		...program.getGlobalDiagnostics(),
		...program.getSyntacticDiagnostics(),
	])
		gap(`compiler:TS${issue.code}`);
	const units = new Map<string, ts.SourceFile>();
	const sites = new Map<string, Call>();
	const declarations: string[] = [];
	const checker = program.getTypeChecker();
	let imports = 0;
	for (const unit of program.getSourceFiles()) {
		if (unit.isDeclarationFile && unit.fileName.startsWith(modules))
			declarations.push(unit.fileName.slice(modules.length));
		if (!sources.has(unit.fileName) || unit.isDeclarationFile) continue;
		const file = unit.fileName.slice(root.length);
		units.set(file, unit);
		for (const node of unit.statements) {
			if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
			const entry = node.moduleSpecifier.text;
			if (packageOf(entry) !== packageName) continue;
			imports++;
			if (/\.[cm]?jsx?$/i.test(file) && !env.project.options.checkJs) gap(`unchecked_js:${file}`);
			const declared = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations;
			if (!declared?.length || !declared.every(fromTarget)) gap(`unresolved_entry:${entry}`);
		}
		const positions = new Map(
			calls
				.filter((l) => l.file === file)
				.map((l) => [unit.getPositionOfLineAndCharacter(l.line - 1, l.column - 1), l.id] as const),
		);
		if (positions.size) collectCalls(unit, positions, sites, checker, fromTarget, gap);
	}
	if (!imports) gap("no_included_import");
	const { diagnostics, externalErrors } = consumerDiagnostics(program, sources, fromTarget, gap);
	const coverage = {
		declarations: declarations.sort(),
		resolvedCalls: sites.size,
		diagnosticCount: diagnostics.length,
	};
	return { units, sites, diagnostics, externalErrors, coverage };
}

function consumerDiagnostics(
	program: ts.Program,
	sources: Files,
	fromTarget: (d: ts.Declaration) => boolean,
	gap: (reason: string) => void,
) {
	const diagnostics: Problem[] = [];
	const externalErrors: Problem[] = [];
	for (const issue of program.getSemanticDiagnostics()) {
		const { file, start, code, messageText } = issue;
		if (!file || start === undefined) {
			gap(`declaration:TS${code}`);
			continue;
		}
		const p = file.getLineAndCharacterOfPosition(start);
		const problem = {
			file: file.fileName.slice(root.length),
			line: p.line + 1,
			column: p.character + 1,
			code,
			message: ts.flattenDiagnosticMessageText(messageText, "\n"),
		};
		const unresolved = [2307, 2688, 2792, 7016].includes(code);
		if (sources.has(file.fileName) && !file.isDeclarationFile) {
			if (unresolved) gap(`unresolved_dependency:TS${code}`);
			diagnostics.push(problem);
		} else if (
			!unresolved &&
			![2304, 2305, 2503, 2694].includes(code) &&
			file.isDeclarationFile &&
			file.fileName.startsWith(modules) &&
			!fromTarget(file)
		) {
			externalErrors.push(problem);
		} else gap(`declaration:TS${code}`);
	}
	return { diagnostics, externalErrors };
}

function collectCalls(
	unit: ts.SourceFile,
	positions: Map<number, string>,
	sites: Map<string, Call>,
	checker: ts.TypeChecker,
	fromTarget: (d: ts.Declaration) => boolean,
	gap: (reason: string) => void,
) {
	function visit(node: ts.Node) {
		if (ts.isCallExpression(node)) {
			const start = node.getStart(unit);
			const id = positions.get(start);
			if (id) {
				const signatures: Signature[] = [];
				for (const signature of checker.getSignaturesOfType(
					checker.getTypeAtLocation(node.expression),
					ts.SignatureKind.Call,
				)) {
					const d = signature.declaration;
					if (!d || ts.isJSDocSignature(d) || !fromTarget(d)) {
						gap(`unresolved_signature:${id}`);
						break;
					}
					signatures.push({
						declaration: d,
						text: checker.signatureToString(signature, node, ts.TypeFormatFlags.NoTruncation),
					});
				}
				if (signatures.length) sites.set(id, { signatures, start, end: node.end });
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(unit);
}

function sameProblem(a: Problem, b: Problem) {
	return (
		a.file === b.file && a.line === b.line && a.column === b.column && a.code === b.code && a.message === b.message
	);
}

function sameSignatures(a: Signature[], b: Signature[]) {
	return (
		a.length === b.length &&
		a.every(({ declaration: left }, i) => {
			const right = b[i].declaration;
			const oldTypes = left.typeParameters ?? [],
				newTypes = right.typeParameters ?? [];
			return (
				oldTypes.length === newTypes.length &&
				oldTypes.every((p, j) => sameType(p, newTypes[j])) &&
				sameType(left.type, right.type) &&
				left.parameters.length === right.parameters.length &&
				left.parameters.every((p, j) => {
					const q = right.parameters[j];
					return (
						!!p.questionToken === !!q.questionToken &&
						!!p.dotDotDotToken === !!q.dotDotDotToken &&
						sameType(p.type, q.type)
					);
				})
			);
		})
	);
}

// Parameter labels and declaration offsets can change without changing the contract.
function sameType(a: ts.Node | undefined, b: ts.Node | undefined): boolean {
	if (!a || !b) return a === b;
	if (a.kind !== b.kind) return false;
	if (ts.isToken(a)) return a.getText() === b.getText();
	const x = a.getChildren(),
		y = b.getChildren();
	return x.length === y.length && x.every((child, i) => sameType(child, y[i]));
}

function describe(call: Call): Evidence[] {
	return call.signatures.map(({ declaration: d, text }) => {
		const site = position(d.getSourceFile(), d);
		const path = site.file.slice(modules.length);
		const packageName = path
			.split("/")
			.slice(0, path.startsWith("@") ? 2 : 1)
			.join("/");
		return { ...site, packageName, file: path.slice(packageName.length + 1), signature: text };
	});
}
