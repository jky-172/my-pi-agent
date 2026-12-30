// Reconstruct the paid batch and a blinded evidence view without consulting checker output or votes.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { safeRead } from "../../../src/tools/project.ts";
import { verifyFlashTariff } from "../../evaluation/flash-budget.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import { type Receipt, reserve, verifyReceipt } from "../week3-explain/transport.ts";
import { render } from "../week3-owner/sheet.ts";
import { parseRank } from "../week3-repair/ranking.ts";
import { live, planned } from "./dispatch.ts";
import { frozen } from "./source.ts";

export const anchor = "7d1253fcb6feb84e1df6a5fe4f418bf0d09760f20ef11748de583ee95f2fdb36";

export async function batch() {
	const { items, manifest } = await planned(anchor);
	const { capMicroCny, detail } = frozen();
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
	const slots = items.flatMap(({ item, slots }) => slots.map((slot) => ({ ...slot, item })));
	const rows = slots
		.flatMap(({ item, id, arm, request }, i) => {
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
			const ticket = digest(["w3-transfer", anchor, id]).slice(0, 6).toUpperCase();
			const packet = digest([ticket, request, receipt.text]);
			// Hide the additional style instruction only. No evidence, schema or answer fields are removed.
			const system = request.system.replace(`\n${detail}`, "");
			return [{ id, arm, item, ticket, packet, choice, request: { ...request, system } }];
		})
		.sort((a, b) => (a.ticket < b.ticket ? -1 : a.ticket > b.ticket ? 1 : 0));
	assert.deepEqual(read("closed.json"), { anchor, attempts, spent });
	assert.deepEqual(readdirSync(live).sort(), Object.keys(hashes).sort());
	assert.equal(new Set(rows.map((r) => r.ticket)).size, rows.length);
	assert.equal(rows.length + failures.length, slots.length);
	const cards = rows.map(({ ticket, packet }) => ({ ticket, packet }));
	const sheet = digest({ anchor, cards });
	const n = cards.length;
	const html = render(rows, sheet)
		.replaceAll("八条解释盲审", `${n} 条解释盲审`)
		.replace("0 / 8", `0 / ${n}`)
		.replace("选完八题", "选完全部题目")
		.replace('rows="10"', `rows="${n + 2}"`)
		.replace("原系统指令、完整输入", "共同系统指令、完整输入")
		.replace("A 为原锁，B 为目标锁。", "本批为静态拟议升级。为保持盲审，仅隐藏可能不同的写作要求，证据完整。")
		.replace(
			"可在对话中写明“整单签认”和 1 至 8 的逐题判断。",
			`请在对话中写明“第三周开发复核签认 ${sheet}”，然后逐行填写六位题号、空格与判断。`,
		);
	const ledger = {
		price: price.quoted,
		attempts,
		capMicroCny,
		estimatedMicroCny: spent - held,
		heldMicroCny: held,
		billedCny: null,
	};
	return { rows, html, summary: { anchor, live: digest(hashes), ledger, failures, cards, sheet, html: hash(html) } };
}
