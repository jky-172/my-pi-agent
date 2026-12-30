// Crash probe for the gap between the custodian commit and the local Durable commit.
import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { localHost } from "../scripts/proactive-fixtures.ts";
import { read } from "../scripts/rsi/archive.ts";
import type { Ledger } from "../src/evolution/holdouts.ts";
import type { ValidationPlan } from "../src/evolution/validation.ts";
import { withAgent } from "../src/runtime/startup.ts";
import type { ProjectScope } from "../src/tools/protocol.ts";

const [dir, session] = process.argv.slice(2);
const { ledger, project, command, plan } = read<{
	ledger: Ledger;
	project: ProjectScope;
	command: unknown;
	plan: Omit<ValidationPlan, "owner" | "reviewer" | "excluded" | "reopen" | "verifiedArchive"> & {
		owner: string;
		reviewer: string;
		excluded: string[];
	};
}>(dir, "request.json");
const { options } = localHost();
options.validationAuthority = {
	ledger,
	lookup: () => ({
		...plan,
		owner: createPublicKey(plan.owner),
		reviewer: createPublicKey(plan.reviewer),
		excluded: new Set(plan.excluded),
		verifiedArchive: () => undefined,
		reopen() {
			const db = new DatabaseSync(ledger.path, { readOnly: true });
			const row = db.prepare("SELECT operation, created FROM bindings WHERE pending=1").get();
			db.close();
			if (row) {
				assert(process.send);
				process.send(row);
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
			}
			return plan.artifacts;
		},
	}),
};
await withAgent(session, (agent) => agent.evolution.govern(project, command), options);
assert.fail("did not stop during commit");
