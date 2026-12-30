// Explore a constrained line selector after both malformed JS submissions. Keep this pair out of primary scoring.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { arr, compile, int } from "@earendil-works/pi-schema";
import { taskContext } from "../../../src/analysis/execution.ts";
import { lookup, requireIndexedSymbol } from "../../../src/tools/call-usage.ts";
import { safeRead } from "../../../src/tools/project.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import { projectLog, receipts } from "../week3/diagnostics.ts";
import { staticBatch } from "../week3/static.ts";
import { account, checkGrant, type Entry, folder, type Mode, turn } from "./ledger.ts";
import { judge, rankingRequest, readChoice } from "./ranking.ts";
import { grant } from "./supplement.ts";
import { verifyReceipt } from "./transport.ts";
import { staticTrial } from "./trial.ts";

export async function constrainedPair(mode: Mode) {
	const cases = staticBatch("verify");
	checkGrant(cases, grant);
	const item = cases[0];
	const { info, details } = item;
	assert.equal(info.caseId, "js-wacz");
	const s = await staticTrial(item, "replay");
	assert.equal(s.first.reason, "invalid_choice");
	const prior: Entry = JSON.parse(safeRead(folder, "extra-js-wacz-first.json"));
	assert.equal(prior.phase, "first");
	verifyReceipt(prior.receipt);
	const entries = [...s.entries, prior];
	const selectors = compile(arr(int({ minimum: 1, maximum: details.ranked.length }), { minItems: 1, maxItems: 1 }));
	const proposed = entries.map((e) => {
		assert(e.receipt.text);
		const ids: unknown = JSON.parse(e.receipt.text).find_call_usage;
		assert(selectors.check(ids));
		return ids[0];
	});
	assert.equal(proposed[0], proposed[1]);
	const call = details.ranked[proposed[0] - 1];
	assert.equal(call.kind, "call");
	const input = {
		ownerId: "demo",
		projectId: info.caseId,
		projectSnapshotRef: info.sourceDigest,
		packageName: info.packageName,
		targetVersion: info.to,
		source: "github" as const,
	};
	const ctx = taskContext("unused", input, {
		authorize: (v) => v === input,
		allowRepository: (_, repository) => repository === info.upstream,
	});
	const pool = {
		ranked: details.ranked,
		gaps: details.gaps,
		snapshot: info.sourceDigest,
		projectId: info.caseId,
		parent: info.sourceDigest,
		packageName: info.packageName,
	};
	const query = {
		packageName: info.packageName,
		importPath: call.entry,
		exportName: call.members[0] ?? call.exportName,
	};
	requireIndexedSymbol(query, pool);
	const result = lookup(query, ctx, pool, [], 2, 1);
	const request = rankingRequest(item, s.p, [result]);
	const sites = item.rows[1].sites;
	const reps = sites.flatMap((site, i) =>
		sites.findIndex((r) => r.file === site.file && r.line === site.line) === i ? [i + 1] : [],
	);
	assert(reps.length >= 3);
	const system = `${request.system}\n补查已完成。无论多少个生产位置，都必须选恰好三个不同文件行，包括必要的测试位置。每行只能用其第一个编号，允许的全体编号是 ${JSON.stringify(reps)}。find_call_usage 返回空数组。`;
	const wire = JSON.parse(JSON.stringify(request.schema));
	wire.json_schema.schema.properties.ids = {
		type: "array",
		items: { type: "integer", enum: reps },
		minItems: 3,
		maxItems: 3,
		uniqueItems: true,
	};
	const first = { ...request, system, schema: wire };
	function read(text: string | null) {
		if (!text) return null;
		try {
			const v = readChoice(item, text);
			return v.ids.every((n) => reps.includes(n)) && !v.find_call_usage.length ? v : null;
		} catch {
			return null;
		}
	}
	const c = read((await turn(item, "follow", first, entries, mode)).text);
	const projection = { request: digest(first), result, c, verified: c ? judge(item, s.p, c) : null };
	if (mode === "dispatch") publish(folder, "constrained-static.json", projection);
	assert.deepEqual(JSON.parse(safeRead(folder, "constrained-static.json")), projection);
	let observation = null;
	if (c) {
		const logs = receipts(item.task).map((r) => projectLog(item.task, r));
		const eRequest = {
			...first,
			prompt: JSON.stringify({ ...JSON.parse(first.prompt), logs, check: info.publicCheck }),
		};
		const e = read((await turn(item, "explain", eRequest, entries, mode)).text);
		observation = { request: digest(eRequest), log: digest(logs), e, verified: e ? judge(item, s.p, e, logs) : null };
	}
	const pair = { projection, observation, additional: entries.slice(2), total: account(entries, s.c.tools + 1) };
	if (mode === "dispatch") publish(folder, "constrained.json", pair);
	assert.deepEqual(JSON.parse(safeRead(folder, "constrained.json")), pair);
	return pair;
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), ["dispatch", hash(readFileSync(import.meta.filename))]);
	assert(!existsSync(join(folder, "constrained.json")), "closed");
	console.log((await constrainedPair("dispatch")).total);
}
