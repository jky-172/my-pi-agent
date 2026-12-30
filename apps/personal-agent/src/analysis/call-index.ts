// Bind each access to its lexical import in the frozen client, even when the upgrade cannot load.
import { createHash } from "node:crypto";
import ts from "typescript";
import { frozenProgram, position } from "./frozen-program.ts";
import { packageOf } from "./import-index.ts";
import type { compareApi, Mode } from "./package-api.ts";

type Binding = { entry: string; mode: Mode | "unknown"; exportName: string; localName: string };
export type Location = Binding &
	ReturnType<typeof position> & {
		snapshot: string;
		id: string;
		kind: "import" | "member" | "call";
		members: string[];
		group: "production" | "test" | "config";
		evidenceRef: string;
	};
export type Client = { files: { file: string; source: string }[]; snapshot: string; manifest?: string; gaps: string[] };
type Delta = ReturnType<typeof compareApi>;

export function scanClient(packageName: string, client: Client) {
	const { files, snapshot } = client;
	const config = files.find((f) => f.file === "tsconfig.json");
	const parsed = config && ts.parseConfigFileTextToJson(config.file, config.source);
	const moduleName = String(parsed?.config?.compilerOptions?.module ?? "").toLowerCase();
	const esm = client.manifest && JSON.parse(client.manifest).type === "module";
	const gaps = new Set(client.gaps);
	if (parsed?.error) gaps.add("config_parse");
	if (files.some((f) => f.file.endsWith(".json") && f !== config)) gaps.add("other_config");
	const sources = files.filter((f) => !f.file.endsWith(".json"));
	const { program, units } = frozenProgram(sources);
	const checker = program.getTypeChecker();
	const locations = new Map<string, Location>();
	let scanned = 0;
	for (const [file, unit] of units) {
		if (program.getSyntacticDiagnostics(unit).length) {
			gaps.add(`syntax:${file}`);
			continue;
		}
		scanned++;
		const mode: Binding["mode"] = /\.m[jt]s$/.test(file)
			? "import"
			: /\.c[jt]s$/.test(file)
				? "require"
				: /\.tsx?$/.test(file)
					? moduleName === "commonjs"
						? "require"
						: /^es(2015|6|2020|2022|next)$/.test(moduleName)
							? "import"
							: "unknown"
					: esm
						? "import"
						: "unknown";
		const group = /(^|\/)(__tests__|tests?|spec)(\/|$)|\.(test|spec)\./i.test(file)
			? "test"
			: /(^|\/)(\.[^/]+|[^/]*\.config)\.[cm]?[jt]sx?$/i.test(file)
				? "config"
				: "production";
		const bindings = new Map<ts.Symbol, Binding>();
		function record(node: ts.Node, b: Binding, kind: Location["kind"], members: string[]) {
			const site = position(unit, node);
			const evidenceRef = `${snapshot}/${file}#L${site.line}C${site.column}`;
			const id = locationId(packageName, evidenceRef, kind);
			locations.set(id, { ...site, ...b, group, snapshot, id, evidenceRef, kind, members });
		}
		for (const s of unit.statements) {
			if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier)) continue;
			const entry = s.moduleSpecifier.text;
			if (packageOf(entry) !== packageName) continue;
			const clause = s.importClause;
			if (!clause) {
				gaps.add("side_effect_import");
				continue;
			}
			if (unit.isDeclarationFile || clause.phaseModifier !== undefined) {
				gaps.add(clause.phaseModifier === ts.SyntaxKind.DeferKeyword ? "deferred_import" : "type_import");
				continue;
			}
			if (mode === "unknown") gaps.add("module_mode");
			function bind(local: ts.Identifier, exportName: string, site: ts.Node) {
				const symbol = checker.getSymbolAtLocation(local);
				if (!symbol || symbol.declarations?.length !== 1) {
					gaps.add("unresolved_binding");
					return;
				}
				const b = { entry, mode, exportName, localName: local.text };
				bindings.set(symbol, b);
				record(site, b, "import", []);
			}
			if (clause.name) bind(clause.name, "default", clause.name);
			const named = clause.namedBindings;
			if (!named) continue;
			if (ts.isNamespaceImport(named)) bind(named.name, "*", named.name);
			else
				for (const spec of named.elements) {
					if (spec.isTypeOnly) {
						gaps.add("type_import");
						continue;
					}
					const original = spec.propertyName ?? spec.name;
					bind(spec.name, original.text, original);
				}
		}
		function visit(node: ts.Node) {
			if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
			if (ts.isExportDeclaration(node)) {
				if (
					!node.moduleSpecifier ||
					!ts.isStringLiteral(node.moduleSpecifier) ||
					packageOf(node.moduleSpecifier.text) === packageName
				)
					gaps.add("reexport");
				return;
			}
			if (
				ts.isCallExpression(node) &&
				(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
					(ts.isIdentifier(node.expression) && node.expression.text === "require"))
			) {
				const arg = node.arguments[0];
				if (!arg || !ts.isStringLiteralLike(arg) || packageOf(arg.text) === packageName)
					gaps.add(node.expression.kind === ts.SyntaxKind.ImportKeyword ? "dynamic_import" : "require");
			}
			if (ts.isExternalModuleReference(node)) gaps.add("require");
			if (ts.isIdentifier(node)) {
				const symbol = checker.getSymbolAtLocation(node);
				const b = symbol && bindings.get(symbol);
				if (b) access(node, b);
			}
			ts.forEachChild(node, visit);
		}
		function access(node: ts.Identifier, b: Binding) {
			let expr: ts.Expression = node;
			const members: string[] = [];
			for (;;) {
				const parent: ts.Node = expr.parent;
				if (
					(ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)) &&
					parent.expression === expr
				) {
					expr = parent;
					continue;
				}
				if (ts.isElementAccessExpression(parent) && parent.expression === expr) {
					gaps.add("computed_member");
					return;
				}
				if (ts.isPropertyAccessExpression(parent) && parent.expression === expr) {
					if (members.length) {
						gaps.add("deep_member");
						return;
					}
					members.push(parent.name.text);
					record(parent.name, b, "member", members);
					expr = parent;
					continue;
				}
				if (ts.isCallExpression(parent) && parent.expression === expr) {
					if (b.exportName === "*" && !members.length) gaps.add("namespace_called");
					else record(parent, b, "call", members);
				} else if (!members.length || ts.isVariableDeclaration(parent) || ts.isReturnStatement(parent))
					gaps.add("possible_forwarding");
				return;
			}
		}
		visit(unit);
	}
	if (!scanned) gaps.add("no_sources");
	return { packageName, snapshot, moduleName, scanned, gaps: [...gaps].sort(), locations: [...locations.values()] };
}

export function locationId(packageName: string, evidenceRef: string, kind: Location["kind"]) {
	return createHash("sha256")
		.update(packageName)
		.update("\0")
		.update(evidenceRef)
		.update("\0")
		.update(kind)
		.digest("hex")
		.slice(0, 24);
}

/** Keep all bindings in the index, but give each physical source line only one place in a review. */
export function distinctSites<T extends Location & { risk: string | null }>(ranked: readonly T[]) {
	const byFile = new Map<string, Map<number, number>>();
	const sites: T[] = [];
	const priority = { call: 0, member: 1, import: 2 };
	for (const site of ranked) {
		let lines = byFile.get(site.file);
		if (!lines) {
			lines = new Map();
			byFile.set(site.file, lines);
		}
		const slot = lines.get(site.line);
		if (slot === undefined) {
			lines.set(site.line, sites.length);
			sites.push(site);
		} else {
			// An unrelated call must never displace a verified risk at the same line.
			const prior = sites[slot];
			if (site.risk === prior.risk && priority[site.kind] < priority[prior.kind]) sites[slot] = site;
		}
	}
	return sites;
}

export function matchSymbol(l: Location, symbol: string) {
	return l.exportName === symbol || l.members[0] === symbol;
}

const order = { production: 0, test: 1, config: 2 };
export function rank(scan: ReturnType<typeof scanClient>, deltas: Delta[]) {
	const ranked = scan.locations
		.map((l) => {
			const name = l.exportName === "*" ? l.members[0] : l.exportName;
			const delta = deltas.find(
				(d) => d.packageName === scan.packageName && d.entry === l.entry && d.mode === l.mode,
			);
			const risk = delta?.changes.find((c) => c.exportName === null || c.exportName === name)?.kind ?? null;
			return { ...l, risk };
		})
		.sort(
			(a, b) =>
				Number(!!b.risk) - Number(!!a.risk) ||
				order[a.group] - order[b.group] ||
				(a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
				a.line - b.line ||
				a.column - b.column ||
				(a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
		);
	return { ranked, top: ranked.slice(0, 3).map((l) => l.id) };
}
