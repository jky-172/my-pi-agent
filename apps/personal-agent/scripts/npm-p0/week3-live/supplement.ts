// Development-only sensitivity analysis. No result here replaces a failed or skipped primary observation.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { storeOnce } from "../ab-session.ts";
import { publish } from "../inputs.ts";
import { hash } from "../projects.ts";
import { digest } from "../week3/cases.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { lines, type StaticCase, staticBatch } from "../week3/static.ts";
import { account, checkGrant, type Entry, folder, type Mode } from "./ledger.ts";
import { type Choice, judge, type Logs, rankingRequest, readChoice, supplement } from "./ranking.ts";
import { reserveMicroCny, send, verifyReceipt } from "./transport.ts";
import { type StaticTrial, staticTrial } from "./trial.ts";

export const grant = "034a395f861ecdcbbf39c503252046444a78e68aff7fbcb77161aedcf2a6b312";
type Queries = ReturnType<typeof supplement>;
type Extra = { phase: "first" | "follow" | "explain"; request: string; receipt: Entry["receipt"] };

function packet(item: StaticCase, state: StaticTrial, queries: Queries, repair: boolean, logs?: Logs) {
	const request = rankingRequest(item, state.p, queries, logs);
	if (repair) {
		const sites = item.rows[1].sites;
		const reps = sites.flatMap((s, i) =>
			sites.findIndex((v) => v.line === s.line && v.file === s.file) === i ? [i + 1] : [],
		);
		request.system +=
			"\n同一行的调用与成员只占一位。ids 只能从下列每行第一处的代表编号中选，不足三个全选。可选编号 " +
			JSON.stringify(reps);
	}
	return request;
}

function extraTrial(item: StaticCase, state: StaticTrial, mode: Mode) {
	const prior = state.entries;
	const extras: Extra[] = [];
	const repair = state.first.reason === "invalid_choice";
	const room = 4 - prior.length - (state.c.status === "completed" ? 1 : 0);
	const { caseId } = item.info;
	let queries: Queries = [];
	let source = "none";
	async function call(phase: Extra["phase"], logs?: Logs) {
		const req = packet(item, state, queries, repair, logs);
		const key = `extra-${caseId}-${phase}`;
		const name = `${key}.json`;
		const held = `${key}.reserved.json`;
		const request = digest(req);
		const spent = account([...prior, ...extras], state.c.tools + queries.length);
		assert(extras.length < room && spent.requests < 4, "case_limit");
		const hold = (bodyHash: string, bytes: number) => ({
			caseId,
			phase,
			request,
			bodyHash,
			bytes,
			reserveMicroCny,
			prior: digest([...prior, ...extras]),
		});
		if (mode === "dispatch" && !existsSync(join(folder, name))) {
			assert(!existsSync(join(folder, held)), "unsettled_extra");
			const publicHold = state.c.status === "completed" ? 90000 : 0;
			const receipt = await send(req, 299000 - spent.ms - publicHold, (bodyHash, bytes) => {
				writeFileSync(join(folder, held), JSON.stringify(hold(bodyHash, bytes)), { flag: "wx", flush: true });
			});
			assert(receipt.bodyHash, "not_sent");
			publish(folder, name, { phase, request, receipt });
			console.log(key, receipt.status, receipt.httpStatus, receipt.ms, receipt.microCny);
			assert(receipt.usage, "pause_unconfirmed_charge");
		}
		const extra: Extra = JSON.parse(safeRead(folder, name));
		const r = extra.receipt;
		verifyReceipt(r);
		assert(extra.phase === phase && request === extra.request && r.bodyHash);
		assert.deepEqual(JSON.parse(safeRead(folder, held)), hold(r.bodyHash, r.bytes), "extra_mismatch");
		extras.push(extra);
		account([...prior, ...extras], state.c.tools + queries.length);
		if (!r.text) return null;
		try {
			const choice = readChoice(item, r.text);
			if (phase !== "first" && choice.find_call_usage.length) return null;
			return choice;
		} catch {
			return null;
		}
	}
	async function rank() {
		let first = state.initial;
		if (repair && room >= 2) first = await call("first");
		let last = first;
		const canProbe = state.c.status === "completed" ? state.queries.length === 0 && room >= 1 : repair && room >= 3;
		if (first && canProbe) {
			const sites = item.rows[1].sites;
			const selected =
				first.ids.find((n) => sites[n - 1].kind === "call") ?? sites.findIndex((s) => s.kind === "call") + 1;
			if (selected) {
				const requested = first.find_call_usage.length ? first.find_call_usage : [selected];
				source = first.find_call_usage.length ? "retry_requested" : "host_forced";
				try {
					queries = supplement(item, { ...first, find_call_usage: requested });
				} catch {
					source = "denied";
					last = null;
				}
				if (queries.length) last = await call("follow");
			}
		}
		return {
			caseId,
			source,
			repair,
			queries,
			first,
			last,
			extra: extras.slice(),
			needsLog: state.c.status !== "completed" && !!last && room > extras.length,
		};
	}
	async function explain(row: Awaited<ReturnType<typeof rank>>, logs: Logs) {
		let answer: Choice | null = null;
		if (row.needsLog) answer = await call("explain", logs);
		return {
			caseId,
			log: row.needsLog ? digest(logs) : null,
			answer,
			verified: answer ? judge(item, state.p, answer, logs) : null,
			extra: extras.slice(),
		};
	}
	return { rank, explain };
}

export async function supplements(cases: StaticCase[], states: StaticTrial[], mode: Mode) {
	checkGrant(cases, grant);
	assert.equal(hash(safeRead(folder, "static.jsonl")), hash(lines(states)));
	const tasks = cases.map((c, i) => extraTrial(c, states[i], mode));
	const ranked = [];
	for (const task of tasks) ranked.push(await task.rank());
	if (mode === "dispatch") storeOnce(folder, "extra-static.jsonl", lines(ranked));
	assert.equal(hash(safeRead(folder, "extra-static.jsonl")), hash(lines(ranked)));
	const pub = publicBatch(cases, "verify");
	const publicRows = [];
	for (const [i, task] of tasks.entries()) publicRows.push(await task.explain(ranked[i], pub[i].publication.logs));
	if (mode === "dispatch") storeOnce(folder, "extra-public.jsonl", lines(publicRows));
	assert.equal(hash(safeRead(folder, "extra-public.jsonl")), hash(lines(publicRows)));
	return { ranked, publicRows };
}

if (import.meta.main) {
	const cases = staticBatch("verify");
	assert.deepEqual(process.argv.slice(2), [
		"dispatch",
		digest([hash(safeRead(folder, "supplement.md")), hash(readFileSync(import.meta.filename))]),
	]);
	assert(!existsSync(join(folder, "extra-public.jsonl")), "closed");
	const states = await Promise.all(cases.map((c) => staticTrial(c, "replay")));
	await supplements(cases, states, "dispatch");
}
