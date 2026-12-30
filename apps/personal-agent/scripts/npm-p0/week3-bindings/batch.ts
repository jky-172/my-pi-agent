// Reconstruct the paid batch and a blinded evidence view without consulting checker output or votes.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { safeRead } from "../../../src/tools/project.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import { type Receipt, reserve, verifyReceipt } from "../week3-explain/transport.ts";

import { parseRank } from "../week3-repair/ranking.ts";

import { encode, live, planned } from "./dispatch.ts";
import { frozen } from "./source.ts";

export const anchor = "38d8e2374d79bb530e2e39c110229c283a49edd55def7159de0bba911351d99a";

export async function batch() {
	const { items, manifest } = await planned(anchor);
	const { capMicroCny } = frozen();
	const hashes: Record<string, string> = {};
	function read(file: string) {
		const raw = safeRead(live, file);
		hashes[file] = hash(raw);
		return JSON.parse(raw);
	}
	const price = read("tariff.json");
	assert.deepEqual(price.quoted, verifyFlashTariff(price.excerpts.join("\n")));
	const hold = reserve("flash");
	let spent = 0,
		attempts = 0,
		held = 0,
		stopped = false;
	const failures: { id: string; reason: string }[] = [];
	const slots = items.flatMap(({ item, slots, source: { mixed, matched } }) =>
		slots.map((slot) => ({ ...slot, item, mixed, matched })),
	);
	const originals = slots.flatMap(({ item, id, request, mixed, matched }, i) => {
		const expected = manifest.requests[i];
		assert.equal(id, expected.id);
		if (stopped) {
			failures.push({ id, reason: "cancelled" });
			return [];
		}
		const file = `${id}.json`;
		const receipt: Receipt = read(file);
		verifyReceipt("flash", receipt);
		if (receipt.status !== "not_sent") {
			assert(spent + hold <= capMicroCny);
			assert.deepEqual(read(`${id}.reserve.json`), { anchor, expected, hold, spent });
			assert.equal(receipt.bodyHash, expected.body);
			assert.equal(receipt.bytes, expected.bytes);
			attempts++;
		}
		spent += receipt.microCny;
		if (!receipt.usage) {
			held += receipt.microCny;
			stopped = true;
		}
		assert(spent <= capMicroCny && receipt.microCny <= hold);
		if (!receipt.text) {
			failures.push({ id, reason: receipt.status });
			return [];
		}
		let choice: ReturnType<typeof parseRank>;
		try {
			choice = parseRank(item, "rerank", receipt.text);
		} catch (e) {
			if (!(e instanceof assert.AssertionError)) throw e;
			failures.push({ id, reason: "invalid_choice" });
			return [];
		}
		const ticket = digest(["w3-bindings", anchor, id]).slice(0, 6).toUpperCase();
		const packet = digest([ticket, request, receipt.text]);
		return [{ id, item, mixed, matched, ticket, packet, choice, request }];
	});
	assert.deepEqual(read("closed.json"), { anchor, attempts, spent });
	assert.deepEqual(readdirSync(live).sort(), Object.keys(hashes).sort());
	const rows = originals.sort((a, b) => a.ticket.localeCompare(b.ticket, "en"));
	assert.equal(new Set(rows.map((r) => r.ticket)).size, rows.length);
	assert.equal(originals.length + failures.length, slots.length);
	const cards = rows.map(({ ticket, packet }) => ({ ticket, packet }));
	const sheet = digest({ anchor, cards });
	const worksheet = encode({
		sheet,
		questions: rows.map(({ ticket, choice, request }) => ({
			ticket,
			choice,
			system: request.system,
			input: JSON.parse(request.prompt),
		})),
	});
	const ledger = {
		price: price.quoted,
		attempts,
		capMicroCny,
		estimatedMicroCny: spent - held,
		heldMicroCny: held,
		billedCny: null,
	};
	return {
		rows,
		worksheet,
		summary: {
			originals: originals.length,

			anchor,
			live: digest(hashes),
			ledger,
			failures,
			cards,
			sheet,
			worksheet: hash(worksheet),
		},
	};
}
