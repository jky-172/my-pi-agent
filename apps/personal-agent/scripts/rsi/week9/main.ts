// The supervisor owns only a job identifier between launches. Disaster recovery uses no live provider.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { checklist } from "../../../src/evolution/checklist.ts";
import { createLedger, reserve } from "../../../src/evolution/holdouts.ts";
import { hash, protocol } from "../../../src/evolution/validation.ts";
import { spawnExperiment } from "../../experiment-child.ts";
import { isolated } from "../../proactive-fixtures.ts";
import { encode, filePin, put, read, seal, verify } from "../archive.ts";
import { type Job, type Phase, type resume, verifyReceipt } from "./custodian.ts";
import { implementation, openPlan, type Plan } from "./experiment.ts";
import { futureCases, syntheticWindow } from "./window.ts";

const phases: Phase[] = ["sealed", "receipt", "settled"];

export async function prepare(path: string, vault: string) {
	mkdirSync(path);
	const dir = realpathSync.native(path);
	const inputs = join(dir, "public"),
		privateDir = join(dir, "private");
	for (const folder of [inputs, privateDir, join(dir, "predictions")]) mkdirSync(folder);
	const window = syntheticWindow();
	const { future, labels } = futureCases();
	put(privateDir, "labels.json", labels);
	const bundle = await build({
		entryPoints: [join(import.meta.dirname, "../worker.ts")],
		bundle: true,
		write: false,
		platform: "node",
		conditions: ["source"],
		format: "cjs",
		logLevel: "error",
	});
	writeFileSync(join(vault, "worker.cjs"), bundle.outputFiles[0].contents, { flag: "wx" });
	function generate(role: string) {
		const { privateKey, publicKey } = generateKeyPairSync("ed25519");
		writeFileSync(join(vault, `${role}.pem`), privateKey.export({ format: "pem", type: "pkcs8" }), {
			flag: "wx",
			mode: 0o600,
			flush: true,
		});
		return publicKey.export({ format: "pem", type: "spki" }).toString();
	}
	const plan: Plan = {
		kind: "synthetic-window-v1",
		window,
		future,
		labels: seal(privateDir),
		worker: filePin(vault, "worker.cjs"),
		implementation: implementation(),
		environment: { node: process.version, arch: process.arch, platform: process.platform },
		protocol,
		positives: 2,
		controls: 2,
		keys: { owner: generate("owner"), reviewer: generate("reviewer") },
	};
	put(inputs, "plan.json", plan);
	const pin = seal(inputs);
	const ledger = createLedger(join(vault, "drill.sqlite"));
	const operation = hash(encode(["window-drill", ledger.id, pin]));
	const created = reserve(
		ledger,
		dir,
		operation,
		[pin, ...future.map((row) => row.input.client.snapshot)],
		Date.now(),
	);
	const job: Job = { ledger, operation, dir, pin, created };
	put(vault, "job.json", job);
	return job;
}

export async function launch(vault: string, operation: string, stop: Phase | "complete") {
	const { child, closed, cleanup, stderr } = spawnExperiment(
		"rsi/week9/custodian.ts",
		[vault, operation, stop],
		() => {},
	);
	try {
		const reply = await Promise.race([once(child, "message"), closed]);
		assert(reply, stderr());
		assert.equal(reply[0].phase, stop);
		if (stop === "complete") {
			await closed;
			assert.equal(child.exitCode, 0, stderr());
			const result: ReturnType<typeof resume> = reply[0].result;
			assert.equal(result.operation, operation);
			return result;
		}
		assert.equal(reply[0].operation, operation);
		assert(child.kill("SIGKILL"));
		await closed;
		assert.notEqual(child.exitCode, 0);
		return undefined;
	} finally {
		await cleanup();
	}
}

function qualification(dir: string, pin: string) {
	const { window } = openPlan(dir, pin);
	return checklist(undefined, { scope: window.scope, action: "commonJsCalls", holdout: "" }, dir, window.cutoff);
}

export async function run(dir: string) {
	return isolated(async (vault) => {
		const { operation, ledger } = await prepare(dir, vault);
		const interruptions: Phase[] = [];
		for (const phase of phases) {
			await launch(vault, operation, phase);
			interruptions.push(phase);
			// A restored process cannot accidentally start the original predictor.
			if (phase === "sealed") renameSync(join(vault, "worker.cjs"), join(vault, "retired.cjs"));
		}
		const checkpoints = () => ({
			ledger: filePin(vault, "drill.sqlite"),
			witness: filePin(vault, "drill.sqlite.witness"),
			predictions: filePin(join(dir, "predictions"), "seal.json"),
			receipt: filePin(dir, "receipt.json"),
		});
		const settled = checkpoints();
		const saved = await launch(vault, operation, "complete");
		assert(saved);
		assert.deepEqual(checkpoints(), settled, "settlement_rewritten");
		const again = await launch(vault, operation, "complete");
		assert.deepEqual(again, saved);
		assert.deepEqual(checkpoints(), settled, "settlement_rewritten");
		put(dir, "audit.json", {
			...saved,
			ledgerId: ledger.id,
			interruptions,
			recovery: { unchanged: true, reopens: 2, predictions: settled.predictions, receipt: settled.receipt },
			independentValidation: qualification(dir, saved.pin),
			live: "P0",
			approved: null,
		});
		return replay(dir, seal(dir));
	});
}

export function replay(dir: string, external: string) {
	verify(dir, external);
	const audit = read<
		ReturnType<typeof resume> & {
			ledgerId: string;
			interruptions: Phase[];
			recovery: { unchanged: boolean; reopens: number; predictions: string; receipt: string };
			independentValidation: ReturnType<typeof qualification>;
			live: string;
			approved: null;
		}
	>(dir, "audit.json");
	const { operation, pin, root, receipt } = audit;
	assert.equal(operation, hash(encode(["window-drill", audit.ledgerId, pin])));
	assert.equal(receipt, filePin(dir, "receipt.json"));
	assert.equal(audit.settlement, hash(encode(["settled", operation, root, receipt])));
	assert.deepEqual(audit.interruptions, phases);
	assert.deepEqual(audit.recovery, { unchanged: true, reopens: 2, predictions: root, receipt });
	assert.equal(audit.live, "P0");
	assert.equal(audit.approved, null);
	assert.deepEqual(audit.independentValidation, qualification(dir, pin));
	assert.deepEqual(audit.summary, verifyReceipt(dir, operation, pin, root));
	return { external, ...audit };
}

if (import.meta.main) {
	const [command, path, pin] = process.argv.slice(2);
	assert(path && ((command === "run" && !pin) || (command === "replay" && pin)), "run NEW_DIR | replay DIR PIN");
	console.log(encode(command === "run" ? await run(resolve(path)) : replay(resolve(path), pin)));
}
