// Reconstruct only evidence available in the original request. No review decision enters the detector.
import assert from "node:assert/strict";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { hash } from "../projects.ts";
import { digest, dir, ids } from "../week3/cases.ts";
import { publicBatch } from "../week3/diagnostics.ts";
import { staticBatch } from "../week3/static.ts";
import { anchor } from "../week3-explain/audit.ts";
import type { run } from "../week3-explain/dispatch.ts";
import { inputs, models, folder as old, stages } from "../week3-explain/inputs.ts";
import { explainDigest } from "../week3-explain/replay.ts";
import { shared } from "../week3-repair/ledger.ts";
import { parseRank, verifyRank } from "../week3-repair/ranking.ts";

export const folder = join(dir, "consistency");
type RecordRow = Awaited<ReturnType<typeof run>>["records"][number];
type View = {
	changes: unknown;
	verifiedProposal: unknown;
	releaseCoverage: unknown;
	candidates: unknown[];
	check?: string;
};

export function corpus() {
	const seal = safeRead(old, "checksums.json");
	assert.equal(hash(seal), explainDigest);
	const files: Record<string, string> = JSON.parse(seal).files;
	function rows(name: string) {
		const raw = safeRead(old, name);
		assert.equal(hash(raw), files[name]);
		return raw.trimEnd().split("\n");
	}
	const records: RecordRow[] = rows("predictions.jsonl").map((l) => JSON.parse(l));
	const blind: { id: string; caseId: string; review: string; explanation: string }[] = rows("blind-review.jsonl").map(
		(l) => JSON.parse(l),
	);
	assert.equal(records.length, 24);
	assert.equal(blind.length, records.length);
	assert.equal(new Set(blind.map((b) => b.id)).size, records.length);
	const cases = staticBatch("verify");
	const pub = publicBatch(cases, "verify");
	return cases.flatMap((item, i) => {
		const { caseId } = item.info;
		assert.equal(caseId, ids[i]);
		const p = shared(item);
		return stages.flatMap((stage) => {
			const logs = stage === "public" ? pub[i].publication.logs : undefined;
			const { request } = inputs(item, logs);
			const input = digest(request);
			const { changes, verifiedProposal, releaseCoverage, candidates, check }: View = JSON.parse(request.prompt);
			return models.map((model) => {
				const record = records.find((r) => r.caseId === caseId && r.model === model && r.stage === stage);
				assert(record?.choice && record.check && record.receipt && record.inputDigest === input);
				const id = digest([anchor, model, caseId, stage]).slice(0, 20);
				const b = blind.find((b) => b.id === id);
				assert(b?.review === "pending" && b.caseId === caseId && b.explanation === record.choice.explanation);
				assert.equal(record.receipt, `${caseId}-${stage}-${model}.json`);
				const raw = safeRead(old, record.receipt);
				assert.equal(hash(raw), files[record.receipt]);
				const choice = parseRank(item, logs ? "explain" : "rerank", JSON.parse(raw).text);
				assert.deepEqual(choice, record.choice);
				const verified = verifyRank(item, p, choice, logs);
				assert.equal(verified.reason, record.row.reason);
				assert.equal(verified.decision, record.row.decision);
				assert.equal(record.accepted, !verified.reason.startsWith("unsupported"));
				return {
					id,
					model,
					stage,
					caseId,
					item,
					p,
					choice,
					logs,
					record,
					frozen: record.check.status,
					evidence: {
						input,
						from: item.info.from,
						to: item.info.to,
						changes,
						verifiedProposal,
						releaseCoverage,
						selected: choice.ids.map((n) => candidates[n - 1]),
						check: check ?? null,
						logs: logs ?? null,
					},
				};
			});
		});
	});
}
