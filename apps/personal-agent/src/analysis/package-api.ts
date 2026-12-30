// Compare Node runtime entry points independently of releases and declaration files.
import { posix } from "node:path";
import ts from "typescript";
import { frozenProgram, position } from "./frozen-program.ts";
import { packageOf } from "./import-index.ts";

export type Mode = "import" | "require";
type Files = ReadonlyMap<string, string>;
type Site = ReturnType<typeof position>;
type Surface = {
	names: Map<string, Site[]>;
	unresolved: Set<string>;
	open: boolean;
	hints: { name: string; site: Site }[];
	gaps: string[];
};
type Target = { kind: "blocked" | "unknown" } | { kind: "resolved"; file: string };
type Change = { kind: "subpath_unavailable" | "named_removed" | "default_unavailable"; exportName: string | null };

function manifest(files: Files, path = "package.json"): Record<string, unknown> {
	const value: unknown = JSON.parse(files.get(path) ?? "null");
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_manifest");
	return Object.fromEntries(Object.entries(value));
}

function resolve(files: Files, key: string, mode: Mode) {
	const pkg = manifest(files);
	const route: string[] = [];
	const declarations: string[] = [];
	if (typeof pkg.types === "string") declarations.push(pkg.types);
	function choose(value: unknown): Target {
		if (value === null) return { kind: "blocked" };
		if (typeof value === "string") {
			if (
				!/^\.\/[^\\%*?#]+$/.test(value) ||
				value
					.slice(2)
					.split("/")
					.some((s) => !s || s === ".." || s === "." || s === "node_modules")
			)
				return { kind: "unknown" };
			return files.has(value.slice(2)) ? { kind: "resolved", file: value.slice(2) } : { kind: "unknown" };
		}
		if (!value || typeof value !== "object" || Array.isArray(value)) return { kind: "unknown" };
		const entries = Object.entries(value);
		if (entries.some(([k]) => k.startsWith(".") || /^\d+$/.test(k))) return { kind: "unknown" };
		for (const [k, v] of entries) if (k === "types" && typeof v === "string") declarations.push(v);
		for (const [k, v] of entries) {
			if (!["node", "node-addons", mode, "default"].includes(k)) continue;
			route.push(k);
			return choose(v);
		}
		return { kind: "unknown" };
	}
	function select(): Target {
		const map = pkg.exports;
		if (map == null) {
			route.push(key === "." ? "main" : "legacy");
			const main = key === "." ? (pkg.main ?? "index.js") : key;
			if (typeof main !== "string" || !main) return { kind: "unknown" };
			const path = main.startsWith("./") ? main : `./${main}`;
			const direct = choose(path);
			if (direct.kind === "resolved" || (key !== "." && mode === "import")) return direct;
			// Never skip over a potential JSON/native file to guess a directory index.
			return choose(`${path}.js`);
		}
		route.push("exports");
		if (typeof map === "object" && !Array.isArray(map)) {
			const entries = Object.entries(map);
			if (entries.some(([k]) => k.startsWith("."))) {
				if (entries.some(([k]) => !k.startsWith("."))) return { kind: "unknown" };
				route.push(key);
				const exact = entries.find(([k]) => k === key);
				if (exact) return choose(exact[1]);
				return { kind: entries.some(([k]) => k.includes("*") || k.endsWith("/")) ? "unknown" : "blocked" };
			}
		}
		return key === "." ? choose(map) : { kind: "blocked" };
	}
	const target = select();
	return {
		target,
		route,
		declarations: [...new Set(declarations)].map((path) => ({ path, present: files.has(path.replace(/^\.\//, "")) })),
	};
}

function format(files: Files, file: string) {
	if (file.endsWith(".mjs")) return "esm";
	if (file.endsWith(".cjs")) return "commonjs";
	if (!file.endsWith(".js")) return "unknown";
	let dir = posix.dirname(file);
	while (true) {
		const scope = posix.join(dir, "package.json");
		if (files.has(scope)) return manifest(files, scope).type === "module" ? "esm" : "commonjs";
		if (dir === ".") return "unknown";
		dir = posix.dirname(dir);
	}
}

function exportsOf(
	files: Files,
	file: string,
	mode: Mode,
	seen = new Set<string>(),
	budget = { remaining: 128 },
): Surface {
	const surface: Surface = { names: new Map(), unresolved: new Set(), open: false, hints: [], gaps: [] };
	const { names, gaps, hints, unresolved } = surface;
	function incomplete(reason: string) {
		surface.open = true;
		gaps.push(reason);
		return surface;
	}
	if (seen.has(file)) return incomplete(`reexport_cycle:${file}`);
	if (seen.size >= 32 || --budget.remaining < 0) return incomplete("reexport_limit");
	const source = files.get(file);
	if (source === undefined) return incomplete(`unresolved:${file}`);
	const kind = format(files, file);
	if (kind === "unknown" || (kind === "esm" && mode === "require")) return incomplete(`unsupported_format:${file}`);
	const { units, program } = frozenProgram([{ file, source }]);
	const unit = units.get(file);
	if (!unit || program.getSyntacticDiagnostics(unit).length) return incomplete(`syntax:${file}`);
	for (const s of unit.statements) {
		if (kind === "commonjs") {
			// Assignment sites provide leads only. A later mutation can replace the entire object.
			if (
				ts.isExpressionStatement(s) &&
				ts.isBinaryExpression(s.expression) &&
				s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
			) {
				const { left, right } = s.expression;
				if (ts.isPropertyAccessExpression(left)) {
					hints.push({ name: left.getText(unit), site: position(unit, left) });
					if (left.getText(unit) === "module.exports" && ts.isObjectLiteralExpression(right)) {
						for (const prop of right.properties)
							if (prop.name) hints.push({ name: prop.name.getText(unit), site: position(unit, prop.name) });
					}
				}
			}
			continue;
		}
		if (ts.isExportAssignment(s)) {
			if (!s.isExportEquals) names.set("default", [position(unit, s)]);
			else incomplete("export_equals");
		} else if (ts.isExportDeclaration(s)) {
			if (s.isTypeOnly) continue;
			const spec = s.moduleSpecifier;
			const path =
				spec && ts.isStringLiteral(spec) && /^\.\.?\//.test(spec.text)
					? posix.join(posix.dirname(file), spec.text)
					: null;
			const nested =
				path && !path.startsWith("../") ? exportsOf(files, path, "import", new Set([...seen, file]), budget) : null;
			if (nested) gaps.push(...nested.gaps);
			else if (spec) gaps.push(`external_reexport:${spec.getText(unit)}`);
			const clause = s.exportClause;
			if (!clause) {
				if (!nested || nested.open) incomplete(`open_star:${file}`);
				if (nested) {
					for (const name of nested.unresolved) if (name !== "default") unresolved.add(name);
					for (const [name, sites] of nested.names) {
						if (name === "default") continue;
						if (names.has(name)) unresolved.add(name);
						names.set(name, [position(unit, s), ...sites]);
					}
				}
			} else if (ts.isNamespaceExport(clause)) {
				if (nested && !nested.open) names.set(clause.name.text, [position(unit, clause)]);
				else unresolved.add(clause.name.text);
			} else
				for (const e of clause.elements) {
					if (e.isTypeOnly) continue;
					const name = e.name.text;
					const original = (e.propertyName ?? e.name).text;
					const chain = nested?.names.get(original);
					if (spec && (!chain || nested?.unresolved.has(original))) unresolved.add(name);
					else names.set(name, [position(unit, e), ...(chain ?? [])]);
				}
		} else if (ts.canHaveModifiers(s)) {
			const mods = ts.getModifiers(s) ?? [];
			if (!mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
			if (mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) names.set("default", [position(unit, s)]);
			else if (ts.isVariableStatement(s)) {
				for (const d of s.declarationList.declarations) {
					if (ts.isIdentifier(d.name)) names.set(d.name.text, [position(unit, d.name)]);
					else incomplete("destructured_export");
				}
			} else if ((ts.isClassDeclaration(s) || ts.isFunctionDeclaration(s)) && s.name)
				names.set(s.name.text, [position(unit, s.name)]);
			else incomplete("unsupported_export");
		}
	}
	if (kind === "commonjs") {
		if (mode === "import") names.set("default", [{ file, line: 1, column: 1 }]);
		incomplete("commonjs_dynamic_members");
	}
	for (const n of unresolved) names.delete(n);
	return surface;
}

function inspect(files: Files, key: string, mode: Mode) {
	const entry = resolve(files, key, mode);
	const { target } = entry;
	if (target.kind !== "resolved")
		return { ...entry, format: null, exports: [], unresolved: [], open: true, hints: [], gaps: [target.kind] };
	const kind = format(files, target.file);
	const { names, unresolved, ...rest } = exportsOf(files, target.file, mode);
	return {
		...entry,
		format: kind,
		exports: [...names].map(([name, sites]) => ({
			name,
			sites,
			basis: kind === "commonjs" ? "node_default" : "explicit",
		})),
		unresolved: [...unresolved],
		...rest,
	};
}

export function compareApi(packageName: string, entry: string, mode: Mode, oldFiles: Files, newFiles: Files) {
	if (
		packageOf(entry) !== packageName ||
		entry.split("/").some((p) => !p || p === "." || p === ".." || /[\\%?#]/.test(p))
	)
		throw new Error("invalid_entry");
	const key = `.${entry.slice(packageName.length)}`;
	const before = inspect(oldFiles, key, mode);
	const after = inspect(newFiles, key, mode);
	const changes: Change[] = [];
	if (
		before.target.kind === "resolved" &&
		before.format !== "unknown" &&
		!(before.format === "esm" && mode === "require")
	) {
		if (key !== "." && after.target.kind === "blocked")
			changes.push({ kind: "subpath_unavailable", exportName: null });
		if (after.target.kind === "resolved" && after.format === "esm" && !after.open) {
			for (const { name } of before.exports) {
				if (!after.unresolved.includes(name) && !after.exports.some((e) => e.name === name))
					changes.push({ kind: name === "default" ? "default_unavailable" : "named_removed", exportName: name });
			}
		}
	}
	return { packageName, entry, mode, before, after, changes };
}
