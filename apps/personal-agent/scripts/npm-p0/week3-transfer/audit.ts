// Publish the same blind manifest before and after sign-off. A second seal covers the owner's raw reply.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import { batch } from "./batch.ts";
import { controls, evaluate, signed } from "./compare.ts";
import { encode } from "./dispatch.ts";
import { root } from "./source.ts";

export async function blind() {
	const { rows, html, summary } = await batch();
	const predictions = evaluate(rows);
	const code = Object.fromEntries(
		["batch.ts", "compare.ts", "audit.ts"].map((file) => [file, hash(readFileSync(join(import.meta.dirname, file)))]),
	);
	const sealed = encode({
		...summary,
		code,
		predictions: digest(predictions),
		controls: digest(controls(predictions)),
		pending: rows.length,
		independent: 0,
		status: "awaiting_owner",
		eligibleMissRate: null,
	});
	return { sealed, html, summary, predictions };
}

export async function checkBlind(seal: string) {
	const b = await blind();
	assert.equal(hash(b.sealed), seal, "blind_seal");
	assert.equal(hash(safeRead(root, "sealed.json")), seal);
	assert.equal(hash(safeRead(root, "review.html")), b.summary.html);
	return b;
}

export async function owner(seal: string, ballot: string) {
	const { summary, predictions } = await checkBlind(seal);
	const raw = safeRead(root, "ballot.md");
	assert.equal(hash(raw), ballot, "ballot_changed");
	const { rows, metrics } = signed(raw, summary, predictions);
	const result = {
		seal,
		ballot,
		independent: 0,
		kind: "frozen-development",
		pending: 0,
		metrics,
		synthetic: controls(predictions),
	};
	const files = { "decisions.json": encode(rows), "metrics.json": encode(result) };
	const checksum = encode(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, hash(v)])));
	return { files, checksum, result };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "blind") {
		const { summary, html, sealed } = await blind();
		assert(summary.cards.length > 0);
		storeOnce(root, "sealed.json", sealed);
		storeOnce(root, "review.html", html);
		console.log(hash(sealed), summary.sheet, summary.cards.length, summary.ledger, summary.failures.length);
	} else {
		assert(args.length === 3 && args[0] === "owner");
		const { files, checksum } = await owner(args[1], args[2]);
		for (const [name, body] of Object.entries(files)) storeOnce(root, name, body);
		storeOnce(root, "checksums.json", checksum);
		console.log(hash(checksum));
	}
}
