// Derive extra same-file CommonJS calls from the checker's lexical symbols, never from a name match.
import ts from "typescript";
import { type Client, type Location, locationId } from "../../../src/analysis/call-index.ts";
import { type frozenProgram, position } from "../../../src/analysis/frozen-program.ts";
import { packageOf } from "../../../src/analysis/import-index.ts";

export type BindingKind = "var" | "direct" | "alias";
type Fact = { kind: BindingKind; call: Location };
type Origin = { entry: string; exportName: string; members: string[] };
type Binding = Origin & { kind: "var" | "const" | "alias"; declaration: ts.VariableDeclaration };

/** Share the original pass's whole-project program. Facts exclude calls already handled by its const rule. */
export function bindingFacts(name: string, client: Client, { program, units }: ReturnType<typeof frozenProgram>) {
	const checker = program.getTypeChecker();
	const facts: Fact[] = [];
	for (const unit of units.values()) {
		if (unit.isDeclarationFile || program.getSyntacticDiagnostics(unit).length) continue;
		// Only skip impossible files. Escaped literals and identifiers must still reach the checker.
		if (!unit.text.includes("require") && !unit.text.includes("\\u")) continue;
		if (!unit.text.includes(name) && !unit.text.includes("\\")) continue;
		inspect(unit, checker, name, client.snapshot, facts);
	}
	return facts;
}

function inspect(unit: ts.SourceFile, checker: ts.TypeChecker, name: string, snapshot: string, facts: Fact[]) {
	const file = unit.fileName;
	const group = /(^|\/)(__tests__|tests?|spec)(\/|$)|\.(test|spec)\./i.test(file)
		? "test"
		: /(^|\/)(\.[^/]+|[^/]*\.config)\.[cm]?[jt]sx?$/i.test(file)
			? "config"
			: "production";
	const bindings = new Map<ts.Symbol, Binding>();
	const names = new Set<string>();
	const uncertain = new Set<string>();
	const start = facts.length;
	let dynamicScope = false;

	function load(node: ts.Expression) {
		if (!ts.isCallExpression(node) || node.questionDotToken || node.arguments.length !== 1) return;
		const {
			expression,
			arguments: [arg],
		} = node;
		if (!ts.isIdentifier(expression) || expression.text !== "require" || !ts.isStringLiteral(arg)) return;
		if (packageOf(arg.text) !== name || checker.getSymbolAtLocation(expression)?.declarations?.length) return;
		return arg.text;
	}

	function valueSymbol(id: ts.Identifier) {
		return ts.isShorthandPropertyAssignment(id.parent)
			? checker.getShorthandAssignmentValueSymbol(id.parent)
			: checker.getSymbolAtLocation(id);
	}

	function origin(value: ts.Expression) {
		const { root, members } = path(value);
		const entry = load(root);
		if (entry) return { entry, exportName: "*", members, kind: "direct" as const, localName: "require" };
		if (!ts.isIdentifier(root) || !names.has(root.text)) return;
		const symbol = valueSymbol(root);
		const source = symbol && bindings.get(symbol);
		if (!source || !initialized(source.declaration, root)) return;
		return { ...source, members: [...source.members, ...members], localName: root.text };
	}

	function declare(declaration: ts.VariableDeclaration) {
		if (!declaration.initializer || !ts.isVariableDeclarationList(declaration.parent)) return;
		const source = origin(declaration.initializer);
		if (!source) return;
		const { entry, exportName, members } = source;
		const scope = declaration.parent.flags & ts.NodeFlags.BlockScoped;
		if (source.kind === "alias" || (scope && scope !== ts.NodeFlags.Const)) return;
		const kind = source.kind !== "direct" || members.length ? "alias" : scope ? "const" : "var";
		function register(id: ts.Identifier, origin: Origin) {
			const symbol = checker.getSymbolAtLocation(id);
			if (!symbol || symbol.declarations?.length !== 1) {
				// In JS the checker may merge a property write with the declaration of its receiver.
				uncertain.add(origin.entry);
				return;
			}
			names.add(id.text);
			bindings.set(symbol, { entry, exportName: origin.exportName, members: origin.members, kind, declaration });
		}
		if (ts.isIdentifier(declaration.name)) register(declaration.name, source);
		else if (ts.isObjectBindingPattern(declaration.name)) {
			for (const element of declaration.name.elements) {
				const key = element.propertyName ?? element.name;
				if (
					element.initializer ||
					element.dotDotDotToken ||
					!ts.isIdentifier(element.name) ||
					!ts.isIdentifier(key)
				)
					continue;
				// Module destructuring names an export. Destructuring a member extends its original path.
				register(
					element.name,
					exportName === "*" && !members.length
						? { entry, exportName: key.text, members: [] }
						: { entry, exportName, members: [...members, key.text] },
				);
			}
		}
	}

	function record(node: ts.CallExpression) {
		const source = origin(node.expression);
		if (!source || source.kind === "const") return;
		const { kind, entry, exportName, members, localName } = source;
		const point = position(unit, node);
		const evidenceRef = `${snapshot}/${file}#L${point.line}C${point.column}`;
		const id = locationId(name, evidenceRef, "call");
		facts.push({
			kind,
			call: {
				...point,
				id,
				snapshot,
				group,
				evidenceRef,
				kind: "call",
				mode: "require",
				entry,
				exportName,
				members,
				localName,
			},
		});
	}

	function collect(node: ts.Node) {
		// The base expression of a class runs at definition time, even with type arguments.
		if (ts.isPartOfTypeNode(node)) return;
		if (ts.isVariableDeclaration(node)) declare(node);
		if (ts.isCallExpression(node)) record(node);
		ts.forEachChild(node, collect);
	}
	collect(unit);
	if (facts.length === start) return;

	// A closure declared before the import can run later. Follow writes back through local
	// declarations even when their order or destructuring cannot prove a call.
	const visited = new Set<ts.Symbol>();
	function traceWrite(id: ts.Identifier) {
		const symbol = valueSymbol(id);
		if (id.text === "require" && !symbol?.declarations?.length) dynamicScope = true;
		if (!symbol || visited.has(symbol)) return;
		visited.add(symbol);
		const source = bindings.get(symbol);
		if (source) {
			uncertain.add(source.entry);
			return;
		}
		for (const declaration of symbol.declarations ?? []) {
			if (declaration.getSourceFile() !== unit) continue;
			let owner: ts.Node = declaration;
			while (ts.isBindingElement(owner)) {
				if (owner.initializer) mutation(owner.initializer);
				owner = owner.parent.parent;
			}
			if ((ts.isVariableDeclaration(owner) || ts.isParameter(owner)) && owner.initializer)
				mutation(owner.initializer);
		}
	}

	function mutation(expr: ts.Expression) {
		const { root } = path(expr);
		if (ts.isObjectLiteralExpression(root)) {
			for (const property of root.properties) {
				if (ts.isShorthandPropertyAssignment(property)) mutation(property.name);
				if (ts.isPropertyAssignment(property)) mutation(property.initializer);
				if (ts.isSpreadAssignment(property)) mutation(property.expression);
			}
		} else if (ts.isArrayLiteralExpression(root)) {
			for (const element of root.elements) mutation(element);
		} else if (ts.isSpreadElement(root)) mutation(root.expression);
		else if (ts.isElementAccessExpression(root)) mutation(root.expression);
		else if (ts.isIdentifier(root)) traceWrite(root);
		else if (ts.isConditionalExpression(root)) {
			mutation(root.whenTrue);
			mutation(root.whenFalse);
		} else if (ts.isBinaryExpression(root)) {
			const op = root.operatorToken.kind;
			if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) mutation(root.left);
			if (
				op === ts.SyntaxKind.BarBarToken ||
				op === ts.SyntaxKind.QuestionQuestionToken ||
				op === ts.SyntaxKind.AmpersandAmpersandToken ||
				op === ts.SyntaxKind.CommaToken ||
				op === ts.SyntaxKind.EqualsToken
			)
				mutation(root.right);
		} else {
			const entry = load(root);
			if (entry) uncertain.add(entry);
		}
	}

	function check(node: ts.Node) {
		if (dynamicScope || ts.isPartOfTypeNode(node)) return;
		if (ts.isWithStatement(node)) dynamicScope = true;
		else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && names.has(node.name.text)) {
			// JS can give two var/require declarations different symbols but resolve both uses to the first.
			const symbol = checker.resolveName(node.name.text, node.name, ts.SymbolFlags.Value, false);
			const original = symbol && bindings.get(symbol);
			if (original && original.declaration !== node) uncertain.add(original.entry);
		} else if (ts.isBinaryExpression(node)) {
			const op = node.operatorToken.kind;
			if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) mutation(node.left);
			// A reassigned alias has no unique initializer to follow from a later write.
			if (
				op === ts.SyntaxKind.EqualsToken ||
				op === ts.SyntaxKind.QuestionQuestionEqualsToken ||
				op === ts.SyntaxKind.BarBarEqualsToken ||
				op === ts.SyntaxKind.AmpersandAmpersandEqualsToken
			)
				mutation(node.right);
		} else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
			if (!ts.isVariableDeclarationList(node.initializer)) mutation(node.initializer);
		} else if (ts.isDeleteExpression(node)) mutation(node.expression);
		else if (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) {
			if (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
				mutation(node.operand);
		} else if (ts.isCallExpression(node)) {
			const { root, members } = path(node.expression);
			const method = members.at(-1) ?? (ts.isIdentifier(root) ? root.text : "");
			if (method === "eval") dynamicScope = true;
			const target = node.arguments[0];
			if (target) {
				if (ts.isStringLiteral(target) && /mock|stub|replace/i.test(method)) uncertain.add(target.text);
				if (
					/^(assign|definePropert(y|ies)|set|setPrototypeOf|deleteProperty|spyOn|mock|stub|replace(Property)?)$/.test(
						method,
					)
				)
					mutation(target);
			}
		}
		ts.forEachChild(node, check);
	}
	check(unit);
	if (dynamicScope) facts.length = start;
	else if (uncertain.size) {
		let keep = start;
		for (let i = start; i < facts.length; i++) if (!uncertain.has(facts[i].call.entry)) facts[keep++] = facts[i];
		facts.length = keep;
	}
}

function path(value: ts.Expression) {
	const members: string[] = [];
	let root = value;
	for (;;) {
		if (ts.isPropertyAccessExpression(root) && ts.isIdentifier(root.name)) members.push(root.name.text);
		else if (ts.isElementAccessExpression(root) && ts.isStringLiteral(root.argumentExpression))
			members.push(root.argumentExpression.text);
		else if (
			!ts.isParenthesizedExpression(root) &&
			!ts.isNonNullExpression(root) &&
			!ts.isAsExpression(root) &&
			!ts.isSatisfiesExpression(root) &&
			!ts.isTypeAssertionExpression(root)
		)
			return { root, members: members.reverse() };
		root = root.expression;
	}
}

function initialized(declaration: ts.VariableDeclaration, use: ts.Node) {
	const statement = declaration.parent.parent;
	if (!ts.isVariableStatement(statement)) return false;
	const block = statement.parent;
	if (!ts.isSourceFile(block) && !ts.isBlock(block)) return false;
	if (!(statement.declarationList.flags & ts.NodeFlags.Const)) {
		for (let scope: ts.Node = block; !ts.isSourceFile(scope) && !ts.isFunctionLike(scope); scope = scope.parent)
			if (ts.isIterationStatement(scope, false)) return false;
	}
	let child = use;
	while (child.parent !== block) {
		if (ts.isSourceFile(child)) return false;
		child = child.parent;
	}
	if (child.pos < statement.end) return false;
	if (!ts.isFunctionDeclaration(child)) return true;
	// Hoisted functions can run before their source position. Require a simple loading prefix
	// that neither invokes nor leaks a function before this binding has been initialized.
	if (ts.getCombinedModifierFlags(child) & ts.ModifierFlags.Export) return false;
	for (const item of block.statements) {
		if (ts.isExpressionStatement(item) && ts.isStringLiteral(item.expression)) continue;
		if (!ts.isVariableStatement(item)) return false;
		for (const previous of item.declarationList.declarations) {
			if (!previous.initializer || ts.isArrayBindingPattern(previous.name)) return false;
			if (
				ts.isObjectBindingPattern(previous.name) &&
				previous.name.elements.some(
					(b) => b.initializer || !ts.isIdentifier(b.name) || (b.propertyName && !ts.isIdentifier(b.propertyName)),
				)
			)
				return false;
			if (previous === declaration) return true;
			const { root } = path(previous.initializer);
			if (
				ts.isCallExpression(root) &&
				ts.isIdentifier(root.expression) &&
				root.expression.text === "require" &&
				root.arguments.length === 1 &&
				ts.isStringLiteral(root.arguments[0])
			)
				continue;
			if (!ts.isIdentifier(root) && !ts.isLiteralExpression(root)) return false;
		}
	}
	return false;
}
