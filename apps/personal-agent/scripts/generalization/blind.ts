// Blind readers only see public text. Verify each reader's own syntax without exposing the other review.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agree, parseReview } from "../holdout/reviews.ts";
import type { Item } from "../holdout/select.ts";
import { root } from "./host-lock.ts";

function read(items: Item[], side: "a" | "b") {
	const rows = readFileSync(join(root, `review-${side}.txt`), "utf8")
		.trim()
		.split(/\r?\n/);
	assert.equal(rows.length, items.length);
	return items.map((item, i) => parseReview(item, rows[i]));
}

export function reviews(items: Item[]) {
	const first = read(items, "a");
	const second = read(items, "b");
	return { first, second, consensus: first.map((a, i) => agree(a, second[i])) };
}

if (import.meta.main) {
	const [action, side] = process.argv.slice(2);
	const items: Item[] = JSON.parse(readFileSync(join(root, "inputs.json"), "utf8"));
	if (action === "--check") {
		assert(side === "a" || side === "b");
		console.log("Reviewed", read(items, side).length);
	} else {
		const start = Number(action),
			end = Number(side);
		assert(start >= 1 && end >= start && end <= 200);
		for (const { id, packageName, targetVersion, release } of items.slice(start - 1, end)) {
			console.log(id, packageName, targetVersion);
			release.rawBody.split(/\r\n?|\n/).forEach((line, i) => {
				if (line.trim()) console.log(i + 1, line);
			});
		}
	}
}
