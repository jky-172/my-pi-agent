// Offline corroboration only. Two snapshots cannot attribute a change to a release or prove runtime behavior.
import assert from "node:assert/strict";
import { posix } from "node:path";
import ts from "typescript";
import { frozenProgram, position } from "../../src/analysis/frozen-program.ts";
import { compareApi } from "../../src/analysis/package-api.ts";
import type { openArtifact } from "./registry.ts";

type Package = ReturnType<typeof openArtifact>;
type Entry = ReturnType<typeof compareApi>["before"];

/** Compare only a static CommonJS root shorthand backed by one local module's same-name function. */
export function packageEvidence(before: Package, after: Package, names: string[]) {
	const { name } = before.ref;
	assert.equal(name, after.ref.name, "different_packages");
	assert(before.ref.role === "locked" && after.ref.role === "locked", "unlocked_package");
	assert.notEqual(before.ref.version, after.ref.version, "same_version");
	// Reuse entry resolution only. Hints are never evidence of a binding.
	const api = compareApi(name, name, "require", before.files, after.files);
	const left = rootBindings(before.files, api.before);
	const right = rootBindings(after.files, api.after);
	const comparisons = [...new Set(names)].map((name) => {
		const a = left?.(name);
		const b = right?.(name);
		return {
			name,
			before: a?.sites ?? null,
			after: b?.sites ?? null,
			bodyChanged: a && b ? !sameBody(a.body, b.body) : null,
		};
	});
	return {
		scope: "commonjs_direct_body_only",
		typescript: ts.version,
		before: before.ref,
		after: after.ref,
		comparisons,
	};
}

// Accept only const bindings followed by a single, terminal module.exports assignment.
function readModule(files: Package["files"], file: string) {
	const source = files.get(file);
	if (source === undefined) return;
	const { units, program } = frozenProgram([{ file, source }]);
	const unit = units.get(file);
	if (!unit || program.getSyntacticDiagnostics(unit).length) return;
	const end = unit.statements.at(-1);
	if (!end || !ts.isExpressionStatement(end) || !ts.isBinaryExpression(end.expression)) return;
	const { left, operatorToken, right } = end.expression;
	if (
		operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
		!ts.isPropertyAccessExpression(left) ||
		left.questionDotToken ||
		!ts.isIdentifier(left.expression) ||
		left.expression.text !== "module" ||
		left.name.text !== "exports"
	)
		return;
	const reserved = new Set(["module", "exports", "require"]);
	const imports = new Map<string, ts.StringLiteral>();
	const functions = new Map<string, ts.ConciseBody>();
	for (const s of unit.statements.slice(0, -1)) {
		if (ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === "use strict")
			continue;
		if (!ts.isVariableStatement(s) || s.modifiers || !(s.declarationList.flags & ts.NodeFlags.Const)) return;
		for (const { name, initializer: value } of s.declarationList.declarations) {
			if (!value) return;
			if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
				if (!ts.isIdentifier(name) || reserved.has(name.text) || referencesModule(value)) return;
				reserved.add(name.text);
				functions.set(name.text, value.body);
				continue;
			}
			if (
				!ts.isCallExpression(value) ||
				value.questionDotToken ||
				!ts.isIdentifier(value.expression) ||
				value.expression.text !== "require" ||
				value.arguments.length !== 1
			)
				return;
			const spec = value.arguments[0];
			if (!ts.isStringLiteral(spec) || !/^\.\.?\//.test(spec.text)) return;
			if (ts.isIdentifier(name)) {
				if (reserved.has(name.text)) return;
				reserved.add(name.text);
				imports.set(name.text, spec);
			} else if (ts.isObjectBindingPattern(name)) {
				for (const b of name.elements) {
					if (
						b.initializer ||
						b.dotDotDotToken ||
						(b.propertyName && !ts.isIdentifier(b.propertyName)) ||
						!ts.isIdentifier(b.name) ||
						reserved.has(b.name.text)
					)
						return;
					reserved.add(b.name.text);
				}
			} else return;
		}
	}
	return { unit, imports, functions, right };
}

function referencesModule(node: ts.Node): boolean {
	if (ts.isIdentifier(node) && ["module", "exports", "require"].includes(node.text)) return true;
	return ts.forEachChild(node, referencesModule) ?? false;
}

function rootBindings(files: Package["files"], entry: Entry) {
	if (entry.target.kind !== "resolved" || entry.format !== "commonjs") return;
	const file = entry.target.file;
	const root = readModule(files, file);
	if (!root || !ts.isObjectLiteralExpression(root.right)) return;
	const props = new Map<string, ts.Identifier>();
	const seen = new Set<string>();
	for (const p of root.right.properties) {
		if (!p.name || !ts.isIdentifier(p.name) || seen.has(p.name.text) || p.name.text === "__proto__") return;
		seen.add(p.name.text);
		if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer && root.imports.has(p.name.text)) {
			props.set(p.name.text, p.name);
		} else if (
			!ts.isPropertyAssignment(p) ||
			!ts.isPropertyAccessExpression(p.initializer) ||
			!ts.isIdentifier(p.initializer.expression) ||
			!root.imports.has(p.initializer.expression.text)
		)
			return;
	}
	return (name: string) => {
		const prop = props.get(name);
		const spec = root.imports.get(name);
		if (!prop || !spec || !/^\.\/(?:[\w-]+\/)*[\w-]+(?:\.c?js)?$/.test(spec.text)) return;
		const path = posix.join(posix.dirname(file), spec.text);
		const target = /\.c?js$/.test(path) ? path : `${path}.js`;
		// Never cross package scopes or infer directory, JSON, native, or ESM resolution.
		for (let dir = posix.dirname(target); dir !== "."; dir = posix.dirname(dir)) {
			if (files.has(posix.join(dir, "package.json")) || posix.basename(dir) === "node_modules") return;
		}
		if (file.endsWith(".cjs") && target.endsWith(".js")) return;
		const child = readModule(files, target);
		if (!child || !ts.isIdentifier(child.right) || child.right.text !== name) return;
		const body = child.functions.get(name);
		if (!body) return;
		const sites = {
			property: position(root.unit, prop),
			require: position(root.unit, spec),
			assignment: position(child.unit, child.right),
			body: position(child.unit, body),
		};
		return { sites, body };
	};
}

// Retain statement boundaries (including automatic semicolon insertion), operator tokens and literal values.
function sameBody(a: ts.Node, b: ts.Node): boolean {
	if (a.kind !== b.kind) return false;
	if (ts.isStringLiteral(a) && ts.isStringLiteral(b)) return a.text === b.text;
	if (ts.isToken(a)) return a.getText() === b.getText();
	function children(node: ts.Node) {
		return node
			.getChildren()
			.filter(
				(n, i, all) =>
					!ts.isJSDoc(n) &&
					(n.kind !== ts.SyntaxKind.SemicolonToken || ts.isForStatement(node)) &&
					!(n.kind === ts.SyntaxKind.CommaToken && i === all.length - 1),
			);
	}
	const x = children(a);
	const y = children(b);
	return x.length === y.length && x.every((n, i) => sameBody(n, y[i]));
}
