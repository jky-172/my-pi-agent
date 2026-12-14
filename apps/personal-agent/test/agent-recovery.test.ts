// Each point has an independent expected continuation, including the no-budget and terminal cases.
import assert from "node:assert/strict";
import { test } from "node:test";
import { probes, runAgentRecovery } from "../scripts/agent-recovery.ts";

const finish = ["assess_impact", "finalize"];
const analyze = ["agent_analysis", ...finish];
const normal = ["toolUse", "stop"];
const expected = {
	A: { phases: analyze, statuses: normal },
	B: { phases: analyze, statuses: ["unknown", ...normal] },
	B1: { phases: ["agent_analysis"], statuses: ["unknown"] },
	C1: { phases: analyze, statuses: ["stop"] },
	C2: { phases: analyze, statuses: normal },
	D: { phases: finish, statuses: normal },
	E: { phases: [], statuses: normal },
};

for (const probe of probes) {
	test(`${probe.id}: SIGKILL at ${probe.point} with ${probe.limit} model attempts`, { timeout: 90000 }, async () => {
		const result = await runAgentRecovery(probe);
		assert.deepEqual(result.resumed.phases, expected[probe.id].phases);
		assert.deepEqual(result.statuses, expected[probe.id].statuses);
		assert.equal(result.reports, probe.id === "B1" ? 0 : 1);
	});
}
