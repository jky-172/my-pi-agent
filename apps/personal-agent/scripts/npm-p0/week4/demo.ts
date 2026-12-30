// Read-only interview demos. All real usage below comes from the historical development archive.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dir } from "../week3/cases.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import type { Label, Prediction } from "../week3/score.ts";
import { staticBatch } from "../week3/static.ts";
import { digest, store } from "../week3-closeout/seal.ts";
import { replay } from "../week3-repair/replay.ts";
import { evaluate } from "./metrics.ts";

function load<T>(name: string): T[] {
	return readFileSync(join(dir, name), "utf8")
		.trimEnd()
		.split(/\r?\n/)
		.map((s) => JSON.parse(s));
}
export async function development() {
	const verified = await replay();
	const inputs = staticBatch("verify").map((c) => ({
		...c.info,
		language: c.info.publicCheck === "load" ? "JS" : "TS",
	}));
	const rows = [...load<Prediction>("repair/arms.jsonl"), ...load<Prediction>("rule-predictions.jsonl")];
	const first = load<{ first: { row: Prediction } }>("repair/static.jsonl").map((r) => r.first.row);
	const labels = load<Label>("labels.jsonl");
	const result = evaluate(
		inputs,
		rows,
		labels,
		first,
		verified.comparison.map((r) => r.queries.length),
	);
	assert.deepEqual(
		result.groups.map((g) => g.top3),
		verified.groups.map((g) => g.top3),
	);
	const pairs = result.pairs.map((p) => ({ pair: p.pair, planned: p.planned, common: p.common, changes: p.changes }));
	return {
		origin: "w3-repair-1 / development",
		root: verified.digest,
		coverage: verified.pairs.coverage.primary,
		pairs,
		matched: verified.pairs.pairs.find((r) => r.pair === "C/control"),
		tools: verified.pairs.tools,
		groups: verified.groups,
		language: result.language,
		upstream: result.upstream,
		cost: verified.bill,
	};
}

async function main() {
	const [mode, output] = process.argv.slice(2);
	if (mode === "load") {
		const cases = staticBatch("verify");
		const { task, info, details } = cases[0];
		assert.equal(info.caseId, "js-wacz");
		const { publication: p, rows } = publicBatch(cases, "verify")[0];
		console.log("公开开发回放 · js-wacz", info.packageName, info.from, "→", info.to);
		const api = details.api.find((a) => a.entry === info.packageName);
		assert(api);
		console.log("入口", api.before.target, api.after.target, "差异", api.changes);
		for (const n of [9, 222]) console.log("index.js", n, task.plan.sources["index.js"].split("\n")[n - 1].trim());
		console.table(p.logs.map((r) => ({ round: r.label, version: r.version, exit: r.exit, entry: r.entry })));
		console.log(p.logs[1].text.split("\n").slice(0, 5).join("\n"));
		assert.equal(rows[3].sites[0].line, 9);
		console.log("第 9 行加载失败。第 222 行是静态关联，未证明已执行。");
		return;
	}
	assert(mode === "pairs" || mode === "archive");
	const result = await development();
	console.log(result.origin, result.root, result.coverage);
	console.table(
		result.pairs.map(({ pair, common: c }) => ({
			pair,
			common: c.cases,
			eligible: c.eligible,
			wins: c.wins,
			ties: c.ties,
			losses: c.losses,
			net: c.net,
			microCny: c.deltaMicroCny,
		})),
	);
	console.log(
		"等轮数实查对照",
		result.tools.queried,
		"改变前三",
		result.tools.changed,
		"池外新增",
		result.tools.outsidePool,
	);
	console.log("历史开发用量，非本周消费", result.cost.all);
	if (mode === "archive") {
		const raw = `${JSON.stringify(result, null, 2)}\n`;
		store(output, "development.json", raw);
		console.log("development", digest(raw));
		return;
	}
	const raw = readFileSync(join(dir, "repair/checksums.json"));
	assert.equal(digest(raw), result.root);
	const changed = Buffer.concat([raw, Buffer.from(" ")]);
	assert.throws(() => assert.equal(digest(changed), result.root, "wrong_archive"), /wrong_archive/);
	console.log("合成篡改 · 内存副本多一个空格，原根拒绝。磁盘档案未变。");
}
if (import.meta.main) await main();
