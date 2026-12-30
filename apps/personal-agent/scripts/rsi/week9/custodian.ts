// A complete custodian process. Each launch reopens the separate vault, ledger and original archive.
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, sign, verify as verifySignature } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { advance, type Ledger, matches } from "../../../src/evolution/holdouts.ts";
import { type Evidence, hash } from "../../../src/evolution/validation.ts";
import { acquireGuard } from "../../../src/runtime/instance-guard.ts";
import { encode, filePin, loadOrPut, read, seal, verify } from "../archive.ts";
import { calculate, openPlan, predict } from "./experiment.ts";

export type Job = { ledger: Ledger; pin: string; created: number; dir: string; operation: string };
export type Phase = "sealed" | "receipt" | "settled";

function message(role: "owner" | "reviewer", operation: string, body: string) {
	return Buffer.from(`personal-rsi/window-drill/v1/${role}/${operation}/${hash(body)}\n`);
}

export function verifyReceipt(dir: string, operation: string, pin: string, root: string) {
	const { summary, result, plan } = calculate(dir, pin, root);
	assert.deepEqual(read(dir, "score.json"), result, "score_drift");
	const receipt = read<Evidence>(dir, "receipt.json");
	const owner = createPublicKey(plan.keys.owner),
		reviewer = createPublicKey(plan.keys.reviewer);
	assert(owner.asymmetricKeyType === "ed25519" && reviewer.asymmetricKeyType === "ed25519" && !owner.equals(reviewer));
	for (const role of ["owner", "reviewer"] as const) {
		assert(
			verifySignature(
				null,
				message(role, operation, receipt.body),
				plan.keys[role],
				Buffer.from(receipt[role], "base64"),
			),
			"signature_invalid",
		);
	}
	assert.deepEqual(JSON.parse(receipt.body), summary, "signed_result_drift");
	return summary;
}

export function resume(vault: string, operation: string, checkpoint: (phase: Phase) => void) {
	const guard = acquireGuard(vault);
	try {
		const job = read<Job>(vault, "job.json");
		const { ledger, pin, created, dir } = job;
		assert.equal(job.operation, operation, "wrong_operation");
		assert.equal(hash(encode(["window-drill", ledger.id, pin])), operation, "binding_drift");
		const bound = (head: string) => matches(ledger, dir, operation, created, head);
		const plan = openPlan(dir, pin);
		const key = (role: "owner" | "reviewer") => {
			const privateKey = createPrivateKey(readFileSync(join(vault, `${role}.pem`)));
			assert(createPublicKey(privateKey).equals(createPublicKey(plan.keys[role])), "key_drift");
			return privateKey;
		};
		const owner = key("owner"),
			reviewer = key("reviewer");
		const folder = join(dir, "predictions");
		if (bound("locked")) {
			// Never replace or reseal an ambiguous set following an interrupted launch.
			assert(!existsSync(join(folder, "seal.json")), "unanchored_seal");
			assert.equal(filePin(vault, "worker.cjs"), plan.worker, "worker_drift");
			predict(dir, pin, plan, join(vault, "worker.cjs"));
			const sealed = seal(folder);
			advance(ledger, dir, operation, "locked", sealed);
			checkpoint("sealed");
		}
		const root = filePin(folder, "seal.json");
		verify(folder, root);
		if (bound(root)) {
			const { summary, result } = calculate(dir, pin, root);
			loadOrPut(dir, "score.json", result);
			const body = encode(summary);
			loadOrPut(dir, "receipt.json", {
				body,
				owner: sign(null, message("owner", operation, body), owner).toString("base64"),
				reviewer: sign(null, message("reviewer", operation, body), reviewer).toString("base64"),
			});
			verifyReceipt(dir, operation, pin, root);
			advance(ledger, dir, operation, root, filePin(dir, "receipt.json"));
			checkpoint("receipt");
		}
		const receipt = filePin(dir, "receipt.json");
		const settlement = hash(encode(["settled", operation, root, receipt]));
		const pending = bound(receipt);
		assert(pending || bound(settlement), "unknown_checkpoint");
		const summary = verifyReceipt(dir, operation, pin, root);
		if (pending) {
			advance(ledger, dir, operation, receipt, settlement);
			checkpoint("settled");
		}
		assert(bound(settlement), "unsettled");
		return { operation, pin, root, receipt, settlement, summary };
	} finally {
		guard.release();
	}
}

if (import.meta.main) {
	const [vault, operation, stop] = process.argv.slice(2);
	assert(process.send && vault && operation);
	const result = resume(vault, operation, (phase) => {
		if (phase !== stop) return;
		process.send?.({ phase, operation });
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
	});
	process.send({ phase: "complete", result });
}
