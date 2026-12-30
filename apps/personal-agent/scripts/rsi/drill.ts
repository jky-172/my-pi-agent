// Run the non-publishing shadow, confirmation, restart and rollback sequence in a disposable session.
import assert from "node:assert/strict";
import { withAgent } from "../../src/runtime/startup.ts";
import { isolated, localHost } from "../proactive-fixtures.ts";
import { prepareDrill } from "./rehearsal.ts";

await isolated(async (directory) => {
	const { options, calls } = localHost();
	const { scope, version } = await withAgent(
		directory,
		async (agent) => {
			const { scope, taskId, signalId, send } = await prepareDrill(agent);
			const locked = await send({ kind: "rehearse", revision: 0, taskId, action: "commonJsCalls" });
			const version = locked.versions[0].version;
			const shadow = await send({ kind: "shadow", revision: locked.revision, version, signalId });
			assert.equal(shadow.shadow, version);
			const confirmed = await send({ kind: "confirmDrill", revision: shadow.revision, version });
			assert.equal(confirmed.rehearsal, version);
			assert.equal(confirmed.approved, null);
			return { scope, version };
		},
		options,
	);
	await withAgent(
		directory,
		async (agent) => {
			const before = (await agent.evolution.records(scope))?.policies;
			assert.equal(before?.rehearsal, version);
			const after = await agent.evolution.govern(scope, {
				kind: "rollback",
				revision: before.revision,
				version,
				reason: "manual",
			});
			assert(
				after &&
					after.rehearsal === "P0" &&
					after.offline === "P0" &&
					after.live === "P0" &&
					!after.shadow &&
					!after.approved,
			);
			assert.deepEqual(calls, { http: 0, model: 0 });
			console.log(
				JSON.stringify(
					{
						kind: "synthetic-drill",
						independentValidation: "not_run",
						optimizer: "M0",
						calls,
						before: before.rehearsal,
						after,
					},
					null,
					2,
				),
			);
		},
		options,
	);
});
