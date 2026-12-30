import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parseBallot } from "../scripts/npm-p0/week3-owner/ballot.ts";
import { render } from "../scripts/npm-p0/week3-owner/sheet.ts";

const read = (name: string) =>
	readFileSync(new URL(`../experiments/npm-p0/week-3/owner/${name}`, import.meta.url), "utf8");
const html = read("review.html");
const { packets }: { packets: { ticket: string }[] } = JSON.parse(read("plan.json"));

test("all eight sections reproduce the original explanation, answer fields, evidence and schema without prior ratings", () => {
	const articles = [...html.matchAll(/<article [^>]+>([\s\S]*?)<\/article>/g)];
	assert.equal(articles.length, 8);
	assert.equal(packets.length, 8);
	assert.doesNotMatch(
		html,
		/GLM-|Flash|SiliconFlow|assessment|verdicts|blindRead|type="radio"[^>]*checked|<script src|<form/i,
	);
	for (const [i, { ticket }] of packets.entries()) {
		const card = read(`${ticket}.md`);
		const section = articles[i][1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
		const explanation = card.split("## 原始解释")[1].split("##")[0].trim();
		assert(section.includes(`<blockquote>${explanation}</blockquote>`));
		const system = card.split("## 模型收到的系统指令")[1].split("##")[0].trim();
		assert(section.includes(`<pre>${system}</pre>`));
		const blocks = [...card.matchAll(/\x60{3}json\r?\n([\s\S]*?)\r?\n\x60{3}/g)].map((m) => JSON.parse(m[1]));
		assert.equal(blocks.length, 3);
		const pre = [...section.matchAll(/<pre>([\s\S]*?)<\/pre>/g)].map((m) => m[1]);
		assert.deepEqual(
			[pre[0], ...pre.slice(-2)].map((v) => JSON.parse(v)),
			blocks,
		);
		const choices = [...section.matchAll(/<input type="radio" name="([^"]+)" value="([^"]+)">/g)];
		assert.deepEqual(
			choices.map((m) => [m[1], m[2]]),
			["支持", "冲突", "证据不足"].map((label) => [ticket, label]),
		);
	}
});

test("interactive export needs every choice, updates on revision and never interprets input markup", () => {
	const sheet = "1".repeat(64);
	const cards = Array.from({ length: 8 }, (_, i) => ({ ticket: `TEST${i}`, packet: `synthetic${i}` }));
	const fake = "</pre><script>bad()</script>";
	const page = render(
		cards.map(({ ticket }) => ({
			ticket,
			choice: {
				ids: [],
				find_call_usage: [],
				decision: "unknown",
				cause: "insufficient",
				check: "none",
				file: "",
				line: 0,
				signature: "",
				explanation: fake,
			},
			request: {
				prompt: JSON.stringify({ package: fake, from: "1", to: "2", candidates: [], lookups: [] }),
				system: fake,
				schema: {},
			},
		})),
		sheet,
	);
	assert(!page.includes(fake));
	const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)];
	assert.equal(scripts.length, 1);
	const output = { value: "" };
	const button = { disabled: true, addEventListener: () => {} };
	const choices = new Map<string, string>();
	const items = cards.map(({ ticket }) => ({
		id: ticket,
		querySelector: () => (choices.has(ticket) ? { name: ticket, value: choices.get(ticket) } : null),
	}));
	const doc = {
		querySelector: (s: string) =>
			s === "button" ? button : s === "textarea" ? output : { classList: { toggle: () => {} } },
		querySelectorAll: () => items,
		getElementById: () => ({}),
		addEventListener: () => {},
	};
	const refresh: () => void = runInNewContext(`${scripts[0][1]}\nrefresh`, { document: doc, window: doc });
	for (const { ticket } of cards) {
		refresh();
		assert.equal(output.value, "");
		assert(button.disabled);
		choices.set(ticket, "证据不足");
	}
	refresh();
	assert.equal(button.disabled, false);
	assert.equal(parseBallot(output.value, sheet, cards).length, 8);
	choices.set("TEST3", "冲突");
	refresh();
	assert.equal(parseBallot(output.value, sheet, cards)[3].assessment, "conflict");
	choices.delete("TEST3");
	refresh();
	assert(button.disabled);
	assert.equal(output.value, "");
});
