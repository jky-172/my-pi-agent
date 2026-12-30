// Reserve both sides atomically, settle from receipts, and reconstruct the running balance in fixed order.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeRead } from "../../../src/tools/project.ts";
import { publish } from "../inputs.ts";
import { digest, ids } from "../week3/cases.ts";
import { budget, verifyBudget } from "../week3/protocol.ts";
import type { StaticCase } from "../week3/static.ts";
import type { Logs } from "../week3-live/ranking.ts";
import { shared } from "../week3-repair/ledger.ts";
import { evaluate } from "./delivery.ts";
import { cap, folder, inputs, models, pairReserve, type Stage, stages, wire } from "./inputs.ts";
import { type Receipt, send, verifyReceipt } from "./transport.ts";

type Charge = { caseId: string; stage: Stage; model: (typeof models)[number]; receipt: Receipt };
export type Ledger = { charges: Charge[]; files: string[] };

export function allowance(charges: Charge[], caseId: string) {
	const used = charges.reduce((n, c) => n + c.receipt.microCny, 0);
	assert(used <= cap);
	const task = charges.filter((c) => c.caseId === caseId);
	const total = verifyBudget(
		task.map(({ receipt: r }) => ({
			requestOutputs: [r.usage ? r.usage.output - (r.usage.reasoning ?? 0) : budget.outputTokens],
			tools: 0,
			microCny: r.microCny,
			modelMs: r.ms,
		})),
		cap,
	);
	const timeout = Math.floor((budget.modelMs - total.ms) / 2) - 1000;
	const open = used + pairReserve <= cap && !charges.some((c) => !c.receipt.usage) && timeout > 0;
	return { used, timeout, open };
}

export async function pair(
	item: StaticCase,
	logs: Logs | undefined,
	ledger: Ledger,
	anchor: string,
	mode: "dispatch" | "verify",
) {
	const { caseId, request, flashHash } = inputs(item, logs);
	const stage: Stage = logs ? "public" : "static";
	const { charges, files } = ledger;
	const order = stages.indexOf(stage) * ids.length + ids.indexOf(caseId);
	assert(order >= 0 && order < 12 && order === files.length, "slot_denied");
	const { used, timeout, open } = allowance(charges, caseId);
	const inputDigest = digest(request);
	const name = `${caseId}-${stage}`;
	const slot = `${name}.reserved.json`;
	const sealed = await wire(request, flashHash);
	const hold = { anchor, order, caseId, stage, inputDigest, used, timeout, open, pairReserve, sealed } as const;
	if (mode === "dispatch") writeFileSync(join(folder, slot), JSON.stringify(hold), { flag: "wx", flush: true });
	assert.deepEqual(JSON.parse(safeRead(folder, slot)), hold, "invalid_reservation");
	files.push(slot);
	const entries = await Promise.all(
		models.map(async (model) => {
			const file = `${name}-${model}.json`;
			const expected = sealed[model];
			let receipt: Receipt | null = null;
			if (open) {
				if (mode === "dispatch") {
					const r = await send(model, request, timeout, (bodyHash, bytes) => {
						assert(bodyHash === expected.bodyHash && bytes === expected.bytes, "changed_body");
					});
					assert(r.bodyHash, "request_not_sent");
					publish(folder, file, r);
					console.log(name, model, r.status, r.httpStatus, r.ms, r.microCny);
				}
				const saved: Receipt = JSON.parse(safeRead(folder, file));
				verifyReceipt(model, saved);
				assert(
					saved.bodyHash === expected.bodyHash &&
						saved.bytes === expected.bytes &&
						saved.strippedHash === expected.strippedHash,
					"wrong_wire",
				);
				assert(saved.microCny <= expected.reserveMicroCny);
				receipt = saved;
			}
			return { model, receipt, file };
		}),
	);
	const proposal = shared(item);
	return entries.map(({ model, receipt, file }) => {
		if (receipt) charges.push({ caseId, stage, model, receipt });
		allowance(charges, caseId);
		return {
			model,
			caseId,
			stage: hold.stage,
			inputDigest,
			receipt: receipt ? file : null,
			...evaluate(item, proposal, receipt, logs),
		};
	});
}
