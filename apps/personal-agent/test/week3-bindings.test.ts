import assert from "node:assert/strict";
import { test } from "node:test";
import { judge } from "../scripts/npm-p0/week3-bindings/decision.ts";
import { batch } from "../scripts/npm-p0/week3-entries/batch.ts";
import { p } from "../scripts/npm-p0/week3-transfer/cases.ts";

const { rows } = await batch();
function input(ticket: string, explanation?: string) {
	const r = rows.find((r) => r.ticket === ticket);
	assert(r);
	return { p, item: r.item, choice: explanation ? { ...r.choice, explanation } : r.choice };
}
function run(ticket: string, text?: string) {
	return judge(input(ticket, text));
}
test("ranges check all lines against the requested role without counting the end as a total", () => {
	const r = run("FAA739");
	assert.equal(r.bindings, "consistent");
	assert.deepEqual(r.findings.find((f) => f.code === "line_span")?.ids, [1, 2, 3, 4, 5]);
	assert(!r.evidence.some((f) => f.code === "source_line_count"));
	for (const q of ["第13–18行导入", "第 17–13 行导入", "第13至17行调用", "第13、15、18行导入", "第13–999999999行导入"])
		assert.equal(run("FAA739", `lib/index.js ${q}`).bindings, "conflict", q);
	assert.equal(run("FAA739", "lib/index.js 第13–17行导入，共6个生产导入").bindings, "conflict");
});
test("only resolve visible siblings and distinguish filename lists from directory paths", () => {
	const r = run("F504A4");
	assert.equal(r.bindings, "consistent");
	assert.equal(r.findings.find((f) => f.code === "entry_prefix")?.values.length, 3);
	assert.equal(run("D11F1C").bindings, "consistent");
	assert.equal(run("D11F1C", "html.js/wrong.js 存在生产绑定").bindings, "conflict");
	for (const q of ["lib/util/safe.js、missing.js 两个子路径不可用", "lib/util/safe.js、track.js 两个子路径仍可用"])
		assert.equal(run("F504A4", q).bindings, "conflict");
});
test("abbreviations must resolve to a unique entry with a call in scope", () => {
	assert.equal(run("FFCB9C").bindings, "consistent");
	assert.deepEqual(run("FFE627").findings.find((f) => f.code === "entry_short_call")?.ids, [3]);
	assert.equal(run("FFCB9C", "index.js 第 6 行对 find 的调用").bindings, "conflict");
	assert.equal(run("FFE627", "svg 调用").bindings, "conflict");
	const ctx = structuredClone(input("FFCB9C", "生产 find 调用"));
	ctx.item.rows[1].sites.push({ ...ctx.item.rows[1].sites[3], entry: "other/find" });
	assert.equal(judge(ctx).bindings, "review");
});
test("an unverified prediction is withheld even with a separate disclaimer, a direct contradiction takes priority", () => {
	for (const ticket of ["33BF48", "4EBD5A", "6B9430", "7A0020", "96FF51"]) {
		const r = run(ticket);
		assert(
			r.findings.some((f) => f.code === "unverified_load_prediction"),
			ticket,
		);
		assert.equal(r.bindings, "review", ticket);
	}
	assert.equal(run("EE6A34", "该导入会阻止加载，但无执行日志。目标版本为 99.98.97。").bindings, "conflict");
	assert(!run("EE6A34", "不能断言会阻止加载").findings.some((f) => f.code === "unverified_load_prediction"));
	assert(
		!run("EE6A34", "不能断言这些绑定在 2.1.2 中必然加载失败或行为改变").findings.some(
			(f) => f.code === "unverified_load_prediction",
		),
	);
	assert.equal(run("EE6A34", "The import will fail to load.").bindings, "review");
});
test("replay the previous blinded development review, including every withheld uncertainty", () => {
	for (const r of rows) {
		const x = run(r.ticket);
		const expected = ["33BF48", "4EBD5A", "6B9430", "7A0020", "96FF51"].includes(r.ticket) ? "review" : "consistent";
		assert.equal(x.bindings, expected, r.ticket);
	}
});
