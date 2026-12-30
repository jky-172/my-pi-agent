// Synthetic drill only. Never install a validation authority or open an existing user session.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { advance, createLedger, matches, reserve } from "../../../src/evolution/holdouts.ts";
import { hash, preflight, protocol } from "../../../src/evolution/validation.ts";
import { type Agent, withAgent } from "../../../src/runtime/startup.ts";
import { spawnExperiment } from "../../experiment-child.ts";
import { isolated, localHost } from "../../proactive-fixtures.ts";
import { encode, filePin, put, read, seal, verify } from "../archive.ts";
import { prepareDrill } from "../rehearsal.ts";
import { custodian, drillMessage, implementation, type Roots, recompute } from "./custodian.ts";
import { material } from "./material.ts";
import type { Plan } from "./pair.ts";

async function history(agent: Agent) {
	const reports = await Promise.all(["first", "second", "third"].map((id) => agent.lookupAnalysis("demo", id)));
	assert(reports.every((r) => r?.state.outcome?.status === "completed"));
	return { reports, subscriptions: await agent.subscriptions.list("demo"), inbox: await agent.inbox.list("demo") };
}

async function interrupt(dir: string, pin: string, temp: string) {
	const { child, closed, cleanup, stderr } = spawnExperiment("rsi/week8/pair.ts", [dir, pin, temp], () => {});
	try {
		const reply = await Promise.race([once(child, "message"), closed]);
		assert(reply, stderr());
		assert.equal(reply[0].kind, "sealed");
		const root: string = reply[0].root;
		verify(join(dir, "predictions"), root);
		assert(child.kill("SIGKILL"));
		await closed;
		return root;
	} finally {
		await cleanup();
	}
}

export async function run(dir: string) {
	mkdirSync(dir);
	return isolated(async (temp) => {
		const session = join(temp, "session");
		const { options, calls, clock } = localHost();
		const saved = await withAgent(
			session,
			async (agent) => {
				const { scope, taskId, signalId, send } = await prepareDrill(agent);
				const before = await history(agent);
				const locked = await send({ kind: "rehearse", taskId, revision: 0, action: "commonJsCalls" });
				return { scope, signalId, version: locked.versions[0].version, before };
			},
			options,
		);
		const { version, scope, signalId } = saved;
		const owner = generateKeyPairSync("ed25519"),
			reviewer = generateKeyPairSync("ed25519");
		const result = await build({
			entryPoints: [join(import.meta.dirname, "../worker.ts")],
			bundle: true,
			write: false,
			platform: "node",
			conditions: ["source"],
			format: "cjs",
			logLevel: "error",
		});
		writeFileSync(join(temp, "worker.cjs"), result.outputFiles[0].contents, { flag: "wx" });
		const { inputs, labels } = material();
		const privateDir = join(dir, "private"),
			publicDir = join(dir, "public");
		for (const folder of [publicDir, privateDir, join(dir, "predictions")]) mkdirSync(folder);
		put(privateDir, "labels.json", labels);
		const plan: Plan = {
			kind: "synthetic-drill",
			version,
			protocol,
			action: "commonJsCalls",
			inputs,
			positives: 2,
			controls: 2,
			labels: seal(privateDir),
			worker: filePin(temp, "worker.cjs"),
			implementation: implementation(),
			environment: { node: process.version, platform: process.platform, arch: process.arch },
			keys: {
				owner: owner.publicKey.export({ format: "pem", type: "spki" }).toString(),
				reviewer: reviewer.publicKey.export({ format: "pem", type: "spki" }).toString(),
			},
		};
		put(publicDir, "plan.json", plan);
		const pin = seal(publicDir);
		const ledger = createLedger(join(temp, "drill.sqlite"));
		const op = hash(encode(["synthetic-drill", version, pin]));
		const created = reserve(ledger, session, op, [pin, ...inputs.map((row) => row.client.snapshot)], clock.now);
		const roots: Roots = { public: pin, private: plan.labels, predictions: await interrupt(dir, pin, temp) };
		advance(ledger, session, op, "locked", roots.predictions);
		const after = await withAgent(
			session,
			async (agent) => {
				const locked = (await agent.evolution.records(scope))?.policies;
				assert(locked && locked.versions[0].version === version && locked.versions[0].status === "locked");
				assert(matches(ledger, session, op, created, roots.predictions));
				const { archive, score, usage } = recompute(dir, roots);
				const body = encode(archive);
				put(dir, "score.json", { score, usage });
				put(dir, "receipt.json", {
					body,
					owner: sign(null, drillMessage("owner", body), owner.privateKey).toString("base64"),
					reviewer: sign(null, drillMessage("reviewer", body), reviewer.privateKey).toString("base64"),
				});
				const checked = custodian(dir, roots).verifiedArchive(version);
				const settlement = filePin(dir, "receipt.json");
				advance(ledger, session, op, roots.predictions, settlement);
				assert(matches(ledger, session, op, created, settlement));
				assert(!matches(ledger, session, op, created, roots.predictions));
				assert.equal(checked.kind, "synthetic-drill");
				const shadow = await agent.evolution.govern(scope, {
					kind: "shadow",
					version,
					revision: locked.revision,
					signalId,
				});
				assert(shadow?.shadow === version && shadow.live === "P0");
				const confirm = await agent.evolution.govern(scope, {
					kind: "confirmDrill",
					version,
					revision: shadow.revision,
				});
				assert(confirm?.rehearsal === version && !confirm.approved && confirm.live === "P0");
				return confirm;
			},
			options,
		);
		const rollback = await withAgent(
			session,
			async (agent) => {
				const before = (await agent.evolution.records(scope))?.policies;
				assert.deepEqual(before, after);
				const rolled = await agent.evolution.govern(scope, {
					kind: "rollback",
					version,
					revision: after.revision,
					reason: "manual",
				});
				assert(
					rolled &&
						rolled.live === "P0" &&
						rolled.offline === "P0" &&
						!rolled.shadow &&
						!rolled.approved &&
						rolled.rehearsal === "P0",
				);
				assert.deepEqual(await history(agent), saved.before);
				return rolled;
			},
			options,
		);
		assert.deepEqual(calls, { model: 0, http: 0 });
		put(dir, "audit.json", {
			kind: "synthetic-drill",
			optimizer: "M0",
			version,
			roots,
			operation: op,
			independentValidation: preflight(undefined, scope, clock.now),
			calls,
			interruption: "SIGKILL_after_pair_seal",
			settlement: filePin(dir, "receipt.json"),
			historyUnchanged: true,
			confirmed: after.rehearsal,
			rollback,
		});
		return replay(dir, seal(dir));
	});
}

export function replay(dir: string, pin: string) {
	verify(dir, pin);
	const audit = read<{
		kind: string;
		version: string;
		roots: Roots;
		settlement: string;
		independentValidation: { kind: string };
		rollback: { live: string; approved: string | null; rehearsal: string };
	}>(dir, "audit.json");
	assert.equal(audit.kind, "synthetic-drill");
	assert.equal(audit.independentValidation.kind, "not_run");
	assert.equal(audit.settlement, filePin(dir, "receipt.json"));
	assert.equal(audit.rollback.live, "P0");
	assert.equal(audit.rollback.approved, null);
	assert.equal(audit.rollback.rehearsal, "P0");
	const archive = custodian(dir, audit.roots).verifiedArchive(audit.version);
	return {
		pin,
		archive,
		independentValidation: audit.independentValidation,
		live: audit.rollback.live,
		approved: audit.rollback.approved,
	};
}

if (import.meta.main) {
	const [command, path, pin] = process.argv.slice(2);
	assert(path && ((command === "run" && !pin) || (command === "replay" && pin)), "run NEW_DIR | replay DIR PIN");
	console.log(encode(command === "run" ? await run(resolve(path)) : replay(resolve(path), pin)));
}
