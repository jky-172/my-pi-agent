// Runs one synthetic group under Node permissions with only the bundled target readable.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rank, scanClient } from "../../src/analysis/call-index.ts";
import { compareApi, type Mode } from "../../src/analysis/package-api.ts";
import { commonCalls, reorder } from "../npm-p0/week4/pilot-static.ts";
import type { Action, Input, Observation, Policy } from "./policy.ts";

function predict({ name, client, before, after, bodies }: Input, policy: Policy): Observation {
	const scan = scanClient(name, client);
	const left = new Map(before);
	const right = new Map(after);
	const deltas: ReturnType<typeof compareApi>[] = [];
	function add(entry: string, mode: Mode) {
		if (!deltas.some((d) => d.entry === entry && d.mode === mode))
			deltas.push(compareApi(name, entry, mode, left, right));
	}
	for (const site of scan.locations) if (site.mode !== "unknown") add(site.entry, site.mode);
	const base = rank(scan, deltas).ranked;
	const applicable: Action[] = [];
	if (base.length && bodies.some((body) => body.trim())) applicable.push("releaseOrder");
	const requireGap = scan.gaps.includes("require");
	if (requireGap) applicable.push("commonJsCalls", "formatRisk");
	let sites = base;
	let formatRisk = false;
	if (requireGap && (policy.commonJsCalls || policy.formatRisk)) {
		const { calls, loads } = commonCalls(name, client);
		if (policy.commonJsCalls) {
			for (const call of calls) add(call.entry, "require");
			sites = rank({ ...scan, locations: [...scan.locations, ...calls] }, deltas).ranked;
		}
		if (policy.formatRisk) {
			for (const entry of loads) add(entry, "require");
			formatRisk = deltas.some(
				(d) =>
					loads.has(d.entry) && d.mode === "require" && d.before.format === "commonjs" && d.after.format === "esm",
			);
		}
	}
	if (policy.releaseOrder && sites.length) {
		const { ids } = reorder({ pool: sites, bodies });
		const byId = new Map(sites.map((site) => [site.id, site]));
		sites = ids.map((id) => {
			const site = byId.get(id);
			assert(site, "pool_changed");
			return site;
		});
	}
	return { sites, applicable, risk: formatRisk };
}

assert(process.permission && !process.permission.has("child") && !process.permission.has("fs.write"));
for (const name of ["labels-development.json", "labels-heldOut.json", "plan.json"])
	assert.throws(() => readFileSync(name), { code: "ERR_ACCESS_DENIED" });
const blocks: Buffer[] = [];
process.stdin.on("data", (block: Buffer) => blocks.push(block));
process.stdin.on("end", () => {
	// The host sends only the frozen input projection and a whitelisted policy.
	const { inputs, policy }: { inputs: Input[]; policy: Policy } = JSON.parse(Buffer.concat(blocks).toString("utf8"));
	assert.deepEqual(Object.keys(policy).sort(), ["commonJsCalls", "formatRisk", "releaseOrder"]);
	for (const value of Object.values(policy)) assert.equal(typeof value, "boolean");
	for (const input of inputs)
		assert.deepEqual(Object.keys(input).sort(), ["after", "before", "bodies", "client", "name"]);
	const rows = inputs.map((input) => predict(input, policy));
	const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
	process.stdout.write(JSON.stringify({ rows, cpuUs: userCPUTime + systemCPUTime, peakKiB: maxRSS }));
});
