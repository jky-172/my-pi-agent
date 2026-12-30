// Exercise the production Durable commit/query/settle path against an in-memory executor only.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job } from "../ab-plan.ts";
import { driveBatch, type Endpoint, type Receipt } from "../ab-session.ts";
import { digest } from "../week3-closeout/seal.ts";
import { rehearsal } from "./identity.ts";

export async function recovery() {
	const dir = mkdtempSync(join(tmpdir(), "w4-durable-"));
	try {
		const task = `${rehearsal}-restart`;
		const input = digest("synthetic execution input");
		const job: Job = { task, projectId: "fixture", input, label: "A1", runId: digest(`${task}/${input}/A1`) };
		let sends = 0,
			queries = 0,
			expired = false;
		let state: "absent" | "unknown" | "running" | "done" = "absent";
		const receipt: Receipt = { ...job, rows: [], elapsedMs: 1, issue: "synthetic", diskBytes: null };
		const endpoint: Endpoint = async (op) => {
			if (op === "submit") {
				sends++;
				state = "unknown";
				throw Error("after_dispatch");
			}
			queries++;
			if (state === "running") {
				state = "done";
				return { kind: "running" };
			}
			return state === "done" ? { kind: "done", receipt } : { kind: state };
		};
		let crash = true;
		const drive = () =>
			driveBatch(
				{
					root: dir,
					dir,
					task,
					endpoint,
					start: true,
					validate: (r) => assert.deepEqual(r, receipt),
					report: (r) => r.length,
					onCommit: (event) => {
						if (event === "received" && crash) {
							crash = false;
							throw Error("before_settlement");
						}
					},
				},
				[job],
				() => assert(!expired, "expired"),
			);
		await assert.rejects(drive, /after_dispatch/);
		assert.partialDeepStrictEqual(await drive(), { held: job.runId, reason: "unknown" });
		expired = true;
		await assert.rejects(drive, /expired/);
		expired = false;
		state = "running";
		await assert.rejects(drive, /before_settlement/);
		const settled = await drive();
		assert.deepEqual(await drive(), settled);
		assert.equal(sends, 1);
		assert.equal(settled.result, 1);
		return { mode: "synthetic", queries, sends, settled: settled.result, replayed: true };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
if (import.meta.main) console.log(await recovery());
