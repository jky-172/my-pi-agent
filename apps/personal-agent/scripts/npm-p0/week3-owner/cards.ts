// Rebuild anonymized review packets from the exact messages, with no prior ratings or provider metadata.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { hash } from "../projects.ts";
import { digest, dir } from "../week3/cases.ts";
import { corpus, folder as source } from "../week3-consistency/source.ts";
import { inputs } from "../week3-explain/inputs.ts";
import { render } from "./sheet.ts";

export const folder = join(dir, "owner");
export const parent = "f87e256de0a10400aabcec6a1b1b125f03e69cb8c4419bfc9a529220e3630d34";

export function cards() {
	const seal = safeRead(source, "checksums.json");
	assert.equal(hash(seal), parent);
	const raw = safeRead(source, "assessments.jsonl");
	assert.equal(hash(raw), JSON.parse(seal).files["assessments.jsonl"]);
	const reviews: { id: string; assessment: string }[] = raw
		.trimEnd()
		.split("\n")
		.map((l) => JSON.parse(l));
	const ids = new Set(reviews.filter((n) => n.assessment === "review").map((n) => n.id));
	const selected = corpus()
		.filter((s) => ids.has(s.id))
		.map((s) => ({ s, order: digest(["w3-owner-1", parent, s.id]) }));
	assert.equal(selected.length, 8);
	assert.equal(ids.size, 8);
	return selected
		.sort((a, b) => a.order.localeCompare(b.order))
		.map(({ s, order }, i) => {
			const ticket = order.slice(0, 6).toUpperCase();
			const { request } = inputs(s.item, s.logs);
			assert.equal(digest(request), s.record.inputDigest);
			const evidence: unknown = JSON.parse(request.prompt);
			const { explanation, ...answer } = s.choice;
			const block = (value: unknown) =>
				`\n\u0060\u0060\u0060json\n${JSON.stringify(value, null, 2)}\n\u0060\u0060\u0060`;
			const data = `${[
				`# 盲审 ${i + 1}/8 · ${ticket}`,
				"## 原始解释",
				explanation,
				"## 同一回答的结构字段",
				block(answer),
				"## 模型收到的系统指令",
				request.system,
				"## 当次全部输入证据",
				block(evidence),
				"## 输出格式约束",
				block(request.schema),
			].join("\n\n")}\n`;
			return { ticket, file: `${ticket}.md`, data, id: s.id, packet: hash(data), choice: s.choice, request };
		});
}
export function questionnaire() {
	const entries = cards();
	assert.equal(new Set(entries.map((c) => c.ticket)).size, 8, "duplicate_ticket");
	const protocol = hash(safeRead(folder, "protocol.md"));
	const packets = entries.map(({ ticket, packet }) => ({ ticket, packet }));
	const sheet = digest({ parent, protocol, packets });
	const html = render(entries, sheet);
	return { entries, sheet, html, plan: { kind: "w3-owner-1", parent, protocol, packets, sheet, html: hash(html) } };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["prepare"]);
	const { entries, html, plan } = questionnaire();
	for (const { file, data } of entries) {
		storeOnce(folder, file, data);
	}
	storeOnce(folder, "review.html", html);
	storeOnce(folder, "plan.json", `${JSON.stringify(plan, null, 2)}\n`);
	console.log(plan.kind, plan.sheet, plan.html, hash(safeRead(folder, "plan.json")));
}
