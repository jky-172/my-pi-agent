// Keep the new client separate from the original sealed batches.
import assert from "node:assert/strict";
import { join } from "node:path";
import { rank, scanClient } from "../../src/analysis/call-index.ts";
import { compareApi } from "../../src/analysis/package-api.ts";
import { authorize, jobs, order, type Prepared, readPlan } from "./ab-plan.ts";
import { base } from "./inputs.ts";
import type { Grant } from "./projects.ts";
import { pythonUpstream } from "./python-upstream.ts";

export const folder = join(base, "acceptance/proof-setup-python");

export function pythonPlan(allowed: Grant[]) {
	const task = "close-setup-python";
	const { grant, policy } = authorize(task, allowed);
	const { input } = policy;
	const { plan, left, right, files, delta } = readPlan(folder, grant, input);
	const { A, B } = plan.sides;
	const upstream = pythonUpstream(left.root, right.root);
	const { before, after } = upstream;
	const scan = scanClient(plan.package, { files, manifest: A.manifest, snapshot: input, gaps: [] });
	assert(
		scan.locations.length && scan.locations.every((l) => l.entry === plan.package && l.mode === "require"),
		"unexpected_import",
	);
	const api = {
		before: before.ref,
		after: after.ref,
		entries: [compareApi(plan.package, plan.package, "require", before.files, after.files)],
	};
	const { ranked } = rank(scan, api.entries);
	const prediction = {
		task,
		grant,
		input,
		check: policy.check,
		version: "paired-1",
		order,
		from: left.root.version,
		to: right.root.version,
		targetSource: B.sha,
		lockB: B.files["package-lock.json"],
		delta,
		origin: null,
		release: null,
		api,
		ranked,
		configRef: null,
		scanned: scan.scanned,
		gaps: scan.gaps,
		status: ranked.length ? "located" : "insufficient",
		jobs: jobs(task, allowed),
	};
	const prepared: Prepared = { prediction, plan, left, right };
	return { ...prepared, upstream };
}
