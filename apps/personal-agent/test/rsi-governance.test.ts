// Ephemeral keys and protocol fixtures exercise transitions only. They never constitute independent evidence.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { spawnExperiment } from "../scripts/experiment-child.ts";
import { isolated, localHost } from "../scripts/proactive-fixtures.ts";
import { put } from "../scripts/rsi/archive.ts";
import { prepareDrill } from "../scripts/rsi/rehearsal.ts";
import { checklist } from "../src/evolution/checklist.ts";
import { Policies } from "../src/evolution/governance.ts";
import { createLedger } from "../src/evolution/holdouts.ts";
import { lifetimeMs, scopeKey } from "../src/evolution/registry.ts";
import {
	adjudicate,
	hash,
	type Lock,
	planPin,
	preflight,
	registration,
	registrationMessage,
	type Statement,
	signingMessage,
	type ValidationPlan,
} from "../src/evolution/validation.ts";
import { withAgent } from "../src/runtime/startup.ts";

const owner = generateKeyPairSync("ed25519");
const reviewer = generateKeyPairSync("ed25519");
const holdout = hash("test-only-manifest");
const scope = { ownerId: "demo", projectId: "project-b", packageName: "example-sdk" };
function fixture(id: string, ledgerId = "test", action: ValidationPlan["action"] = "commonJsCalls"): ValidationPlan {
	const artifacts = {
		protocol: hash("protocol"),
		isolation: hash("test-only"),
		implementation: hash("impl"),
		environment: hash("env"),
		labels: hash("labels"),
	};
	const plan: ValidationPlan = {
		owner: owner.publicKey,
		reviewer: reviewer.publicKey,
		reviewerId: "fixture-reviewer",
		expiresAt: Date.UTC(2030, 0, 1),
		holdout: id,
		ledgerId,
		action,
		positives: 1,
		controls: 1,
		artifacts,
		reopen: () => artifacts,
		signatures: { owner: "", reviewer: "" },
		cases: ["a", "b"].map((name) => ({
			id: hash(id + name),
			lineage: hash(`lineage${id}${name}`),
			source: hash(`source${id}${name}`),
			repository: hash(`repo${id}${name}`),
			releasePair: hash(`pair${id}${name}`),
		})),
		verifiedArchive: (version) => {
			const pin = registration(plan, scope);
			const {
				kind: _kind,
				holdout: _holdout,
				plan: _ref,
				signedAt: _at,
				independent: _independent,
				isolated: _isolated,
				version: _bound,
				...totals
			} = statement(plan, { holdout: id, version, plan: pin, createdAt: 0 });
			return { kind: "independent", version, plan: pin, totals };
		},
		excluded: new Set([hash("development")]),
	};
	return endorse(plan);
}

function endorse(plan: ValidationPlan) {
	const pin = registration(plan, scope);
	plan.signatures = {
		owner: sign(null, registrationMessage("owner", pin), owner.privateKey).toString("base64"),
		reviewer: sign(null, registrationMessage("reviewer", pin), reviewer.privateKey).toString("base64"),
	};
	return plan;
}

function signed(body: string) {
	return {
		body,
		owner: sign(null, signingMessage("owner", body), owner.privateKey).toString("base64"),
		reviewer: sign(null, signingMessage("reviewer", body), reviewer.privateKey).toString("base64"),
	};
}

// Boundary values for schema and guard tests, confined to the temporary test host.
function statement(plan: ValidationPlan, lock: Lock): Statement {
	return {
		kind: "independent-holdout-v1",
		version: lock.version,
		holdout: lock.holdout,
		plan: lock.plan,
		optimizer: "M0",
		parent: "P0",
		primary: "callTop3",
		archive: hash("unit-test"),
		signedAt: lock.createdAt,
		isolated: true,
		independent: true,
		settled: true,
		complete: true,
		repetitions: 1,
		modelRequests: 0,
		tokens: 0,
		externalRuns: 0,
		microCny: 0,
		wallMs: 1,
		permissionViolations: 0,
		wrongConfirmations: 0,
		positives: 1,
		beforeHits: 0,
		afterHits: 1,
		lostTop3: 0,
		newErrors: 0,
		lostHits: 0,
		newFalseWarnings: 0,
		lostWarnings: 0,
		rows: plan.cases.map(({ id }) => ({ id, baseline: hash(`${id}baseline`), candidate: hash(`${id}candidate`) })),
	};
}

test("two independent roles, frozen pairs, denominators, zero cost and strict improvement are mandatory", () => {
	const plan = fixture(holdout);
	const now = Date.UTC(2026, 0, 1);
	const pin = planPin(plan, scope, now);
	assert(pin);
	for (const change of [
		{ reviewer: owner.publicKey },
		{ reviewerId: scope.ownerId },
		{ expiresAt: now },
		{ excluded: new Set([plan.cases[0].lineage]) },
		{ cases: [plan.cases[0], plan.cases[0]] },
		{ controls: 0 },
		{ positives: 2 },
		{ reopen: () => undefined },
		{ signatures: { owner: "", reviewer: "" } },
		{ action: "releaseOrder" as const },
	])
		assert.equal(planPin({ ...plan, ...change }, scope, now), undefined);
	for (const field of ["id", "lineage", "source", "repository", "releasePair"] as const) {
		const changed = endorse({ ...plan, excluded: new Set([plan.cases[1][field]]) });
		const result = preflight(changed, scope, now);
		assert(result.kind === "not_run" && result.missing.some((item) => item === "fresh_roster"));
	}
	for (const changed of [
		{ ...scope, projectId: "project-a" },
		{ ...scope, ownerId: "second" },
		{ ...scope, packageName: "elsewhere" },
	])
		assert.equal(planPin(plan, changed, now), undefined);
	const lock = { holdout, plan: pin, version: hash("policy"), createdAt: now };
	const base = statement(plan, lock);
	const check = (change: object) => adjudicate(plan, lock, signed(JSON.stringify({ ...base, ...change })), now);
	assert.equal(check({}), "validated");
	for (const change of [
		{ kind: "synthetic" },
		{ independent: false },
		{ complete: false },
		{ isolated: false },
		{ optimizer: "M1" },
		{ modelRequests: 1 },
		{ tokens: 1 },
		{ settled: false },
		{ microCny: undefined },
		{ wallMs: 300001 },
		{ externalRuns: 1 },
		{ permissionViolations: 1 },
		{ wrongConfirmations: 1 },
		{ archive: undefined },
		{ rows: [] },
		{ positives: undefined },
		{ live: true },
	])
		assert.equal(check(change), "invalid_receipt");
	assert.equal(check({ version: hash("other") }), "wrong_receipt");
	assert.equal(check({ archive: hash("unverified") }), "archive_unverified");
	assert.equal(check({ wallMs: 2 }), "archive_unverified");
	assert.equal(check({ rows: [{ ...base.rows[0], candidate: hash("swap") }, base.rows[1]] }), "archive_unverified");
	assert.equal(check({ signedAt: now + 1 }), "wrong_receipt");
	assert.equal(check({ rows: [base.rows[0], base.rows[0]] }), "pairing_incomplete");
	assert.equal(check({ positives: 2 }), "missing_control");
	assert.equal(check({ afterHits: 0 }), "no_gain");
	for (const key of ["newErrors", "lostHits", "newFalseWarnings", "lostWarnings", "lostTop3"])
		assert.equal(check({ [key]: 1 }), "regression");
	const proof = signed(JSON.stringify(base));
	assert.equal(adjudicate(plan, lock, proof, plan.expiresAt), "wrong_receipt");
	const checked = plan.verifiedArchive(lock.version);
	assert(checked);
	assert.equal(
		adjudicate({ ...plan, verifiedArchive: () => ({ ...checked, kind: "synthetic-drill" }) }, lock, proof, now),
		"archive_unverified",
	);
	assert.equal(adjudicate(plan, lock, { ...proof, reviewer: proof.owner }, now), "signature_invalid");
	assert.equal(adjudicate(plan, lock, { ...proof, body: `${proof.body} ` }, now), "signature_invalid");
});

test("drill cannot approve or publish, isolates users and projects, pins shadow, and suppresses revoked evidence", async () => {
	await isolated(async (dir) => {
		const { options, calls } = localHost();
		await withAgent(
			join(dir, "session"),
			async (agent) => {
				const { scope, taskId, send, signalId } = await prepareDrill(agent);
				const candidate = { taskId, action: "commonJsCalls", revision: 0 };
				await assert.rejects(send({ kind: "lock", ...candidate, holdout }), /independent_plan_required/);
				await assert.rejects(
					send({ kind: "rehearse", ...candidate, action: "formatRisk" }),
					/invalid_policy_command/,
				);
				await assert.rejects(send({ kind: "rehearse", ...candidate, ownerId: "second" }), /invalid_policy_command/);
				const locked = await send({ kind: "rehearse", ...candidate });
				const version = locked.versions[0].version;
				const before = await agent.evolution.records(scope);
				assert(before);
				await assert.rejects(
					send({ kind: "shadow", revision: 1, version, signalId: before.signals[0].id }),
					/fresh_signal_required/,
				);
				const observed = await send({ kind: "shadow", revision: 1, version, signalId });
				assert.deepEqual(observed.versions[0].comparison, {
					baselineCalls: 1,
					candidateCalls: 2,
					top3Changed: true,
					modelRequests: 0,
					externalRuns: 0,
					microCny: 0,
				});
				assert.equal(observed.offline, "P0");
				assert.equal(observed.shadow, version);
				assert.equal(observed.approved, null);
				await assert.rejects(
					send({ kind: "approve", revision: 2, version, signature: signed("test").owner }),
					/approval_blocked/,
				);
				await assert.rejects(send({ kind: "publish", revision: 2, version }), /invalid_policy_command/);
				const confirm = { kind: "confirmDrill", revision: 2, version };
				const race = await Promise.allSettled([send(confirm), send(confirm)]);
				assert.equal(race.filter((row) => row.status === "fulfilled").length, 1);
				for (const other of [
					{ ...scope, ownerId: "second" },
					{ ...scope, projectId: "project-a" },
				]) {
					assert.deepEqual((await agent.evolution.records(other))?.policies.versions, []);
					await assert.rejects(agent.evolution.govern(other, confirm), /learning_disabled/);
				}
				await agent.evolution.settings(scope, { kind: "revoke", revision: before.revision, signalId });
				const after = await agent.evolution.records(scope);
				assert(after);
				assert.equal(after.policies.rehearsal, "P0");
				assert.equal(after.policies.versions[0].comparison, undefined);
				assert.equal(after.policies.events.at(-1)?.reason, "revoked");
				assert.deepEqual(after.batches, before.batches);
				assert.deepEqual(await agent.subscriptions.list("demo"), []);
				assert.deepEqual(await agent.inbox.list("demo"), []);
				assert.deepEqual(calls, { model: 0, http: 0 });
			},
			options,
		);
	});
});

test("a signed validation still needs separate owner approval, rollback skips invalid history and survives restart", async () => {
	await isolated(async (dir) => {
		const { options, clock } = localHost();
		const second = hash("second");
		const ledger = createLedger(join(dir, "ledger.sqlite"));
		const plans = new Map([
			[holdout, fixture(holdout, ledger.id)],
			[second, fixture(second, ledger.id, "releaseOrder")],
		]);
		options.validationAuthority = { ledger, lookup: (_, id) => plans.get(id) };
		const saved = await withAgent(
			join(dir, "session"),
			async (agent) => {
				const { scope, taskId, send, signalId } = await prepareDrill(agent);
				async function approve(id: string, action: string, revision: number) {
					const plan = plans.get(id);
					assert(plan);
					const pin = planPin(plan, scope, clock.now);
					assert(pin);
					const locked = await send({ kind: "lock", action, taskId, revision, holdout: id });
					const version = locked.versions.at(-1)?.version;
					assert(version);
					await assert.rejects(
						send({ kind: "shadow", version, signalId, revision: locked.revision }),
						/not_ready_for_shadow/,
					);
					const proof = signed(
						JSON.stringify(statement(plan, { version, plan: pin, holdout: id, createdAt: clock.now })),
					);
					const validated = await send({ kind: "validate", revision: locked.revision, version, ...proof });
					assert.equal(validated.offline, version);
					const observed = await send({ kind: "shadow", version, revision: validated.revision, signalId });
					const request = observed.versions.at(-1)?.approvalRequest;
					assert(request);
					const command = { kind: "approve", version, revision: observed.revision };
					await assert.rejects(send({ ...command, signature: proof.owner }), /owner_signature_required/);
					const approved = await send({
						...command,
						signature: sign(null, Buffer.from(request), owner.privateKey).toString("base64"),
					});
					assert.equal(approved.approved, version);
					assert.equal(approved.shadow, null);
					await assert.rejects(send({ ...command, signature: proof.owner }), /stale_policy/);
					return version;
				}
				const prior = await approve(holdout, "commonJsCalls", 0);
				await assert.rejects(
					send({ kind: "lock", action: "releaseOrder", revision: 4, taskId, holdout }),
					/spent_holdout/,
				);
				const next = await approve(second, "releaseOrder", 4);
				const restored = await send({ kind: "rollback", revision: 8, version: next, reason: "wrong_confirmation" });
				assert.equal(restored.offline, prior);
				assert.equal(restored.approved, prior);
				assert.equal(restored.events.at(-1)?.reason, "wrong_confirmation");
				return { scope, restored, prior };
			},
			options,
		);
		await withAgent(
			join(dir, "session"),
			async (agent) => {
				const records = async () => (await agent.evolution.records(saved.scope))?.policies;
				assert.deepEqual(await records(), saved.restored);
				plans.delete(holdout);
				assert.equal((await records())?.offline, "P0");
				assert.equal((await records())?.approved, null);
				clock.now += lifetimeMs;
				assert((await records())?.versions.every((v) => !v.comparison));
			},
			options,
		);
	});
});

test("sealed shadow drift blocks confirmation and a failed signed receipt cannot be tried again", async () => {
	await isolated(async (dir) => {
		const { options, clock } = localHost();
		const ledger = createLedger(join(dir, "ledger.sqlite"));
		const plan = fixture(holdout, ledger.id);
		options.validationAuthority = { ledger, lookup: () => plan };
		await withAgent(
			join(dir, "session"),
			async (agent) => {
				const { scope, taskId, send, signalId } = await prepareDrill(agent);
				const locked = await send({ kind: "rehearse", taskId, action: "commonJsCalls", revision: 0 });
				const version = locked.versions[0].version;
				await send({ kind: "shadow", revision: 1, version, signalId });
				await agent.harness.commit(async (tx) => {
					const row = (await tx.doc(Policies, scopeKey(scope), null)).versions[0];
					assert(row.shadow);
					row.shadow.pin = hash("drift");
				}, context);
				const result = await send({ kind: "confirmDrill", revision: 2, version });
				assert.equal(result.events.at(-1)?.reason, "seal_drift");
				assert.equal(result.rehearsal, "P0");
				const fresh = await send({ kind: "lock", taskId, action: "commonJsCalls", revision: 3, holdout });
				const pin = planPin(plan, scope, clock.now);
				assert(pin);
				const lock = { version: fresh.versions[1].version, plan: pin, holdout, createdAt: clock.now };
				const report = statement(plan, lock);
				const command = { kind: "validate", revision: 4, version: lock.version };
				const rejected = await send({ ...command, ...signed(JSON.stringify({ ...report, newErrors: 1 })) });
				assert.equal(rejected.events.at(-1)?.reason, "regression");
				await assert.rejects(
					send({ ...command, revision: 5, ...signed(JSON.stringify(report)) }),
					/inactive_version/,
				);
				await assert.rejects(
					send({ kind: "lock", taskId, action: "releaseOrder", revision: 5, holdout: hash("renamed") }),
					/spent_holdout/,
				);
			},
			options,
		);
	});
});

test("two sessions race over shared lineage, rejected preflight consumes nothing and old backups cannot retry", async () => {
	await isolated(async (dir) => {
		const { options } = localHost();
		const ledger = createLedger(join(dir, "custodian.sqlite"));
		const a = fixture(holdout, ledger.id);
		const b = fixture(hash("overlap"), ledger.id);
		b.cases[1].lineage = a.cases[0].lineage;
		endorse(b);
		const plans = [a, b];
		options.validationAuthority = { ledger, lookup: (_, id) => plans.find((p) => p.holdout === id) };
		const sessions = await Promise.all(
			plans.map(async (plan, i) => {
				const path = join(dir, `session${i}`);
				const { command, project } = await withAgent(
					path,
					async (agent) => {
						const { taskId, send, scope: project } = await prepareDrill(agent);
						const command = { kind: "lock", action: plan.action, taskId, holdout: plan.holdout, revision: 0 };
						const reopen = plan.reopen;
						plan.reopen = () => ({ ...plan.artifacts, isolation: "" });
						await assert.rejects(send(command), /independent_plan_required/);
						plan.reopen = reopen;
						return { command, project };
					},
					options,
				);
				cpSync(path, `${path}-backup`, { recursive: true });
				return { path, command, project };
			}),
		);
		const lock = ({ path, command, project }: (typeof sessions)[number]) =>
			withAgent(path, (agent) => agent.evolution.govern(project, command), options);
		const race = await Promise.allSettled(sessions.map(lock));
		const success = race.findIndex((item) => item.status === "fulfilled");
		assert(success >= 0);
		const other = race[1 - success];
		assert(other.status === "rejected" && /spent_holdout/.test(other.reason.message));
		const session = sessions[success];
		const { path } = session;
		cpSync(path, `${path}-copy`, { recursive: true });
		const { project } = session;
		const status = (path: string) =>
			withAgent(
				path,
				async (agent) => (await agent.evolution.records(project))?.policies.versions[0].status,
				options,
			);
		assert.equal(await status(`${path}-copy`), "isolated");
		assert.equal(await status(path), "locked");
		renameSync(path, `${path}-original`);
		renameSync(`${path}-backup`, path);
		await assert.rejects(lock(session), /spent_holdout/);
		renameSync(ledger.path, `${ledger.path}.missing`);
		await assert.rejects(lock(session), /ledger_unavailable/);
	});
});

test("death between reservation and Durable commit recovers the same binding only, then revocation fences the backup", async () => {
	await isolated(async (dir) => {
		const { clock, options } = localHost();
		const ledger = createLedger(join(dir, "custodian.sqlite"));
		const plan = fixture(holdout, ledger.id);
		options.validationAuthority = { ledger, lookup: () => plan };
		const path = join(dir, "session");
		const { project, command } = await withAgent(
			path,
			async (agent) => {
				const { scope: project, taskId } = await prepareDrill(agent);
				return { project, command: { kind: "lock", revision: 0, action: plan.action, taskId, holdout } };
			},
			options,
		);
		put(dir, "request.json", {
			project,
			command,
			ledger,
			plan: {
				...plan,
				excluded: [...plan.excluded],
				owner: plan.owner.export({ format: "pem", type: "spki" }),
				reviewer: plan.reviewer.export({ format: "pem", type: "spki" }),
			},
		});
		const { child, closed, cleanup, stderr } = spawnExperiment("../test/rsi-lock-child.ts", [dir, path], () => {});
		let operation: string;
		try {
			const reply = await Promise.race([once(child, "message"), closed]);
			assert(reply, stderr());
			assert.equal(reply[0].created, clock.now);
			operation = reply[0].operation;
			assert(child.kill("SIGKILL"));
			await closed;
		} finally {
			await cleanup();
		}
		const createdAt = clock.now;
		clock.now += 500;
		const copy = join(dir, "copy");
		cpSync(path, copy, { recursive: true });
		await assert.rejects(
			withAgent(copy, (agent) => agent.evolution.govern(project, command), options),
			/spent_holdout/,
		);
		await withAgent(
			path,
			async (agent) => {
				assert.deepEqual((await agent.evolution.records(project))?.policies.versions, []);
				const result = await agent.evolution.govern(project, command);
				assert.equal(result?.versions[0].status, "locked");
				const book = await agent.harness.snapshot(Policies, scopeKey(project), context);
				assert.equal(book?.versions[0].nonce, operation);
				assert.equal(book?.versions[0].createdAt, createdAt);
			},
			options,
		);
		const backup = join(dir, "backup");
		cpSync(path, backup, { recursive: true });
		await withAgent(
			path,
			async (agent) => {
				const record = await agent.evolution.records(project);
				assert(record);
				await agent.evolution.settings(project, {
					kind: "revoke",
					revision: record.revision,
					signalId: record.signals[0].id,
				});
				assert.equal((await agent.evolution.records(project))?.policies.versions[0].status, "isolated");
			},
			options,
		);
		renameSync(path, join(dir, "revoked"));
		renameSync(backup, path);
		await withAgent(
			path,
			async (agent) => {
				const record = await agent.evolution.records(project);
				assert.equal(record?.policies.versions[0].status, "isolated");
			},
			options,
		);
	});
});

test("qualification checks host registration, reopened proofs and ledger without reserving or scoring", async () => {
	await isolated(async (dir) => {
		const ledger = createLedger(join(dir, "ledger"));
		const session = join(dir, "session");
		mkdirSync(session);
		const now = Date.UTC(2026, 0, 1);
		const plan = fixture(holdout, ledger.id);
		plan.verifiedArchive = () => assert.fail("no scoring in preflight");
		const before = [ledger.path, ledger.witness].map((file) => readFileSync(file));
		const request = { scope, holdout, action: plan.action };
		const review = (change: Partial<ValidationPlan> = {}) =>
			checklist({ ledger, lookup: () => ({ ...plan, ...change }) }, request, session, now);
		assert.equal(checklist(undefined, request, session, now).checks.private_labels, "missing");
		assert.equal(review().kind, "ready");
		assert.equal(review({ action: "releaseOrder" }).checks.registration, "mismatch");
		assert.equal(review({ ledgerId: "other" }).checks.custodian_ledger, "mismatch");
		assert.equal(
			review({
				reopen: () => {
					throw Error("offline");
				},
			}).checks.isolation,
			"unverifiable",
		);
		assert.equal(
			review({ reopen: () => ({ ...plan.artifacts, environment: hash("drift") }) }).checks.environment,
			"mismatch",
		);
		assert.equal(
			review({ signatures: { ...plan.signatures, reviewer: plan.signatures.owner } }).checks.reviewer_signature,
			"invalid_signature",
		);
		assert.equal(review({ signatures: { ...plan.signatures, owner: "" } }).checks.owner_signature, "missing");
		assert.equal(review({ expiresAt: now }).checks.validity, "expired");
		assert.deepEqual(
			[ledger.path, ledger.witness].map((file) => readFileSync(file)),
			before,
		);
		renameSync(ledger.witness, join(dir, "missing"));
		assert.equal(review().checks.custodian_ledger, "unverifiable");
	});
});

test("offline revocation survives stale session restore, explicit reconciliation and a separate ledger rollback", async () => {
	await isolated(async (dir) => {
		const { options } = localHost();
		const ledger = createLedger(join(dir, "ledger"));
		const plan = fixture(holdout, ledger.id);
		options.validationAuthority = { ledger, lookup: () => plan };
		const home = join(dir, "session"),
			backup = join(dir, "backup"),
			old = join(dir, "old"),
			offline = join(dir, "disconnected");
		const project = await withAgent(
			home,
			async (agent) => {
				const { send, taskId, scope } = await prepareDrill(agent);
				assert.equal(agent.evolution.preflight(scope, holdout, plan.action)?.kind, "ready");
				const result = await send({ kind: "lock", holdout, revision: 0, taskId, action: plan.action });
				assert.equal(agent.evolution.preflight(scope, holdout, plan.action)?.checks.custodian_ledger, "spent");
				assert.equal(result.versions[0].status, "locked");
				return scope;
			},
			options,
		);
		cpSync(home, backup, { recursive: true });
		copyFileSync(ledger.path, old);
		renameSync(ledger.path, offline);
		await withAgent(
			home,
			async (agent) => {
				const records = await agent.evolution.records(project);
				assert(records);
				await agent.evolution.settings(project, {
					kind: "revoke",
					revision: records.revision,
					signalId: records.signals[0].id,
				});
				const revoked = await agent.evolution.records(project);
				assert.equal(revoked?.signals[0].status, "revoked");
				assert.equal(revoked?.policies.versions[0].pendingReconciliation, true);
				await assert.rejects(agent.evolution.reconcileRevocations(project), /ledger_unavailable/);
			},
			options,
		);
		renameSync(offline, ledger.path);
		renameSync(home, join(dir, "revoked"));
		renameSync(backup, home);
		await withAgent(
			home,
			async (agent) => {
				const status = async () => (await agent.evolution.records(project))?.policies;
				const stale = await status();
				assert(stale);
				assert.equal(stale.versions[0].status, "isolated");
				assert.equal(stale.versions[0].pendingReconciliation, true);
				assert.equal(stale.versions[0].action, undefined);
				await assert.rejects(
					agent.evolution.govern(project, {
						kind: "reject",
						version: stale.versions[0].version,
						revision: stale.revision,
					}),
					/reconciliation_required/,
				);
				assert.equal(await agent.evolution.reconcileRevocations(project), 1);
				const settled = readFileSync(ledger.path);
				assert.equal(await agent.evolution.reconcileRevocations(project), 0);
				assert.deepEqual(readFileSync(ledger.path), settled);
				const after = await status();
				assert.equal(after?.versions[0].pendingReconciliation, undefined);
				assert.equal(after?.versions[0].status, "isolated");
				assert.equal(after?.live, "P0");
				assert.equal(after?.approved, null);
				assert.equal((await agent.evolution.records(project))?.signals[0].reportId, undefined);
				renameSync(ledger.path, join(dir, "newer"));
				renameSync(old, ledger.path);
				assert.equal((await status())?.versions[0].pendingReconciliation, true);
				assert.equal((await status())?.offline, "P0");
				await assert.rejects(agent.evolution.reconcileRevocations(project), /ledger_unavailable/);
			},
			options,
		);
	});
});
