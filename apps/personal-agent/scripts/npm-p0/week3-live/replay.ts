// Read-only live development replay. Report factual diagnosis separately from the frozen structured verdict.
import assert from "node:assert/strict";
import { safeRead } from "../../../src/tools/project.ts";
import { rebuild } from "../week3/batch.ts";
import { projectLog, receipts } from "../week3/diagnostics.ts";
import { verifyExplanation } from "../week3/model.ts";
import { rootDigest } from "../week3/replay.ts";
import { staticBatch } from "../week3/static.ts";
import { audit } from "./audit.ts";
import { folder } from "./ledger.ts";
import { candidates, supplement } from "./ranking.ts";

export const liveDigest = "8c34a8ed18390751646eb4b311e9f87a268478291a61c3b4d2c5c98e77724ab8";

export async function replay() {
	const study = await audit("verify", liveDigest);
	// Verify the underlying evidence too, including the original execution receipts and external comparison.
	const baseline = rebuild("verify", rootDigest);
	const [js, , , , node] = staticBatch("verify");
	const raw = study.results.constrained.observation;
	assert(raw?.e && raw.verified);
	const logs = receipts(js.task).map((r) => projectLog(js.task, r));
	const { file, line, signature, ids } = raw.e;
	const pool = candidates(js);
	const site = verifyExplanation(js, logs, raw.log, {
		caseId: js.info.caseId,
		from: js.info.from,
		to: js.info.to,
		file,
		line,
		signature,
		log: raw.log,
		ids: ids.map((n) => pool[n - 1].id),
	});
	const nodeFirst = study.records[4].raw.first;
	assert(nodeFirst);
	assert.throws(() => supplement(node, nodeFirst), /upstream_denied/);
	const malformed = JSON.parse(safeRead(folder, "js-wacz-first.json"));
	const attempted: number[] = JSON.parse(malformed.receipt.text).ids;
	assert.deepEqual(
		attempted.map((n) => pool[n - 1].line),
		[9, 222, 222],
	);
	const findings = {
		js: {
			site,
			signature,
			reported: raw.e.decision,
			accepted: raw.verified.decision,
			cause: raw.e.cause,
			check: js.info.publicCheck,
		},
		node: "upstream_denied",
	};
	return { ...study, findings, baseline };
}

if (import.meta.main) {
	assert.deepEqual(process.argv.slice(2), []);
	const { digest, bill, records, pairs, findings, baseline, results } = await replay();
	console.log("w3-dev-1", baseline.digest, baseline.cells, "planned cells");
	console.log(digest, bill.total);
	console.table([
		...bill.stages,
		{ phase: "supplement", ...bill.supplement },
		{ phase: "constrained", ...bill.constrained },
	]);
	console.table(
		results.groups.map(({ group, planned, completed, failed, unsupported, notRun, impact }) => ({
			group,
			planned,
			completed,
			failed,
			unsupported,
			notRun,
			independent: impact.coverage.denominator,
		})),
	);
	console.table(
		records.map((r, i) => ({
			id: r.caseId,
			A: r.A.status,
			first: r.Cfirst.length,
			C: r.C.reason,
			D: r.D.decision,
			E: r.E.reason,
			requests: bill.costs[i].requests,
			microCny: bill.costs[i].microCny,
		})),
	);
	console.table(
		pairs.pairs.map((p) => ({
			pair: p.pair,
			planned: p.planned.cases,
			plannedLosses: p.planned.losses,
			common: p.common.cases,
			eligible: p.common.eligible,
			wins: p.common.wins,
			ties: p.common.ties,
			losses: p.common.losses,
			net: p.common.eligible ? p.common.net : null,
			perNetHit: p.common.microCnyPerNetHit,
		})),
	);
	console.log(findings);
}
