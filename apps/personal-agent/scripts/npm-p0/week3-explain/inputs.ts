// The only prior answer field used for a new prompt is the frozen list of lookup selectors.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { digest, dir, ids } from "../week3/cases.ts";
import { budget } from "../week3/protocol.ts";
import type { StaticCase } from "../week3/static.ts";
import type { Logs } from "../week3-live/ranking.ts";
import { anchor as repairAnchor } from "../week3-repair/controls.ts";
import { checkPlan, folder as repair, shared } from "../week3-repair/ledger.ts";
import { queryCalls } from "../week3-repair/lookup.ts";
import { rankRequest } from "../week3-repair/ranking.ts";
import { repairDigest } from "../week3-repair/replay.ts";
import { config, type Request, reserve, send } from "./transport.ts";

export const folder = join(dir, "explain");
export const cap = 3_300_000;
export const models = ["flash", "glm"] as const;
export const stages = ["static", "public"] as const;
export type Stage = (typeof stages)[number];
export const pairReserve = reserve("flash") + reserve("glm");

function previous(name: string) {
	const manifest = safeRead(repair, "checksums.json");
	assert.equal(hash(manifest), repairDigest, "repair_changed");
	const raw = safeRead(repair, name);
	assert.equal(hash(raw), JSON.parse(manifest).files[name], "incorrect_prior_input");
	return JSON.parse(raw);
}

export function inputs(item: StaticCase, logs?: Logs) {
	const { caseId } = item.info;
	const selectors: number[] = JSON.parse(previous(`${caseId}-first.json`).receipt.text).find_call_usage;
	const queries = queryCalls(item, selectors);
	const p = shared(item);
	const c = rankRequest(item, p, "rerank", queries);
	const request = logs ? rankRequest(item, p, "explain", queries, logs) : c;
	if (logs)
		assert.deepEqual(
			request,
			{ ...c, prompt: JSON.stringify({ ...JSON.parse(c.prompt), logs, check: item.info.publicCheck }) },
			"unmatched_log",
		);
	const slot = logs ? "explain" : queries.length ? "lookup" : "control";
	const prior = previous(`${caseId}-${slot}.reserved.json`);
	assert.equal(digest(request), prior.request, "different_prompt");
	return { caseId, selectors, request, flashHash: prior.bodyHash as string };
}

// Reproduce the complete Pi wire payload offline, including during replay.
export async function wire(request: Request, flashHash: string) {
	const [flash, glm] = await Promise.all(
		models.map(async (model) => {
			const r = await send(model, request, 10000, () => {}, {
				key: "unused",
				request: async () => new Response("", { status: 400 }),
			});
			assert(r.httpStatus === 400 && r.bodyHash && r.strippedHash, "invalid_preflight");
			return { bodyHash: r.bodyHash, bytes: r.bytes, strippedHash: r.strippedHash, reserveMicroCny: reserve(model) };
		}),
	);
	assert.equal(flash.bodyHash, flashHash, "different_flash_payload");
	assert.equal(flash.strippedHash, glm.strippedHash, "different_wire_input");
	return { flash, glm };
}

export function plan(cases: StaticCase[]) {
	checkPlan(cases, repairAnchor);
	assert.deepEqual(
		cases.map((c) => c.info.caseId),
		ids,
	);
	const source = [
		"inputs.ts",
		"dispatch.ts",
		"ledger.ts",
		"transport.ts",
		"delivery.ts",
		"consistency.ts",
		"effects.ts",
		"tariff.ts",
		"../week3-repair/replay.ts",
		"../week3/score.ts",
		"../../evaluation/budget.ts",
		"../../evaluation/flash-budget.ts",
		"../../../src/agent/model.ts",
		"../../../src/agent/analysis-agent.ts",
	];
	const scope = cases.map((c) => {
		const { caseId, selectors, request } = inputs(c);
		return { caseId, selectors, staticRequest: digest(request), proposal: shared(c).checked?.proposal ?? null };
	});
	const requestsTotal = ids.length * stages.length * models.length;
	assert.equal(requestsTotal, 24);
	const flash = config("flash"),
		glm = config("glm");
	assert.deepEqual({ ...flash, modelId: glm.modelId }, glm);
	return {
		id: "w3-explain-1",
		node: process.version,
		repairDigest,
		protocol: hash(safeRead(folder, "protocol.md")),
		source: Object.fromEntries(source.map((f) => [f, hash(readFileSync(join(import.meta.dirname, f)))])),
		flash,
		glm,
		scope,
		stages,
		limits: { ...budget, authorizedMicroCny: cap, requestsTotal, pairReserve },
	};
}

export function check(cases: StaticCase[], anchor: string) {
	const raw = safeRead(folder, "plan.json");
	assert.equal(hash(raw), anchor, "wrong_grant");
	assert.deepEqual(JSON.parse(raw), plan(cases), "plan_drift");
}
