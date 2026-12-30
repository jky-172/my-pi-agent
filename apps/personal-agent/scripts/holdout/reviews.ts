// Adjudicate only exact line-level agreement before dispatch. No predictions enter this module.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Review, Target } from "../evaluation/claims.ts";
import { root } from "./screen.ts";
import type { Item } from "./select.ts";

export function reviews(items: Item[]) {
	const read = (file: string) => readFileSync(join(root, file), "utf8").trim().split(/\r?\n/);
	const a = read("review-a.txt"),
		b = read("review-b.txt");
	assert.equal(a.length, items.length);
	assert.equal(b.length, items.length);
	const first = items.map((item, i) => parseReview(item, a[i]));
	const second = items.map((item, i) => parseReview(item, b[i]));
	const consensus = first.map((label, i) => agree(label, second[i]));
	return { first, second, consensus };
}

export function parseReview({ id, release, packageName }: Item, row: string): Review {
	const [marks, reason] = row.split(/\s+\|\s+/);
	const [name, ...items] = marks.trim().split(/\s+/);
	assert.equal(name, id);
	assert(items.length && reason?.trim(), id);
	const review: Review = { targets: [], excluded: [], pending: [], complete: true };
	if (items.length === 1 && items[0] === "-") return review;
	const lines = release.rawBody.split(/\r\n?|\n/);
	for (const entry of items) {
		const [number, type, symbol, path, ...extra] = entry.split(":");
		const line = Number(number);
		const body = lines[line - 1];
		const quote = body?.trim().replace(/^(?:[-*+]|\d+\.)\s+/, "");
		assert(Number.isSafeInteger(line) && quote && !extra.length, id);
		const position = { releaseId: release.releaseId, line, column: body.indexOf(quote) + 1 };
		if (type === "?") {
			assert(!symbol && !path && !review.pending.some((t) => t.line === line), id);
			review.pending.push(position);
			continue;
		}
		assert(
			type === "behavior" ||
				type === "breaking" ||
				type === "removal" ||
				type === "deprecation" ||
				type === "rename" ||
				type === "planned_removal",
			id,
		);
		if (symbol !== undefined) assert(/^[a-z_$][\w$]*$/i.test(symbol) && body.includes(symbol), id);
		if (path !== undefined)
			assert(symbol && (path === packageName || path.startsWith(`${packageName}/`)) && body.includes(path), id);
		const target: Target = {
			...position,
			changeType: type,
			exportName: symbol ?? null,
			importPath: path ?? null,
			evidenceLevel: path ? "path_verified" : symbol ? "symbol_only" : "insufficient",
		};
		assert(!review.targets.some((t) => isDeepStrictEqual(t, target)), id);
		review.targets.push(target);
	}
	assert(!review.targets.some((t) => review.pending.some((p) => t.line === p.line)), id);
	return review;
}

export function agree(a: Review, b: Review) {
	const result: Review = { targets: [], pending: [], excluded: [], complete: true };
	const marked = [...a.targets, ...b.targets, ...a.pending, ...b.pending];
	const byLine = new Map(marked.map((p) => [p.line, p]));
	for (const [line, { releaseId, column }] of byLine) {
		const first = a.targets.filter((t) => t.line === line);
		const second = b.targets.filter((t) => t.line === line);
		if (
			first.length &&
			first.length === second.length &&
			first.every((t) => second.some((other) => isDeepStrictEqual(t, other)))
		)
			result.targets.push(...first);
		else result.pending.push({ releaseId, line, column });
	}
	return result;
}
