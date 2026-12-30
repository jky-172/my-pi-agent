// Independently verify the complete prediction seal before opening either set of reference labels.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { controls } from "../validation/competition.ts";
import { scoreHuman } from "./human-score.ts";
import { archiveFor, humanPlan, type Plan, plan } from "./plan.ts";
import { reader } from "./receipts.ts";
import { unpack } from "./rules.ts";
import { scoreReplay } from "./score.ts";

export async function replay(dir: string, pin: string) {
	const start = performance.now();
	const raw = readFileSync(join(dir, "manifest.json"));
	const manifest: Plan = JSON.parse(raw.toString("utf8"));
	const { dataset, worker, repeats } = manifest;
	const expected = manifest.schema === 2 ? await humanPlan(dataset, worker) : await plan(dataset, repeats, worker);
	// The reader binds each published seal to its manifest. New runs must match the current implementation.
	if (
		pin === "1f278f7d8aecd3294be0cfcf9428486f00e2d48bde3ac630d467db06cd5d1f7e" ||
		pin === "5d796838a5c726c94556bd6b6a84ad6072d621b52e9eb116455205afa529c490"
	) {
		expected.implementation["run.ts"] = "914cb86152867db29d071bd330bc7cf6c2f7f6460be621b0f75835606d6f823c";
		expected.implementation["plan.ts"] = "da6d686b5ac896b3b1b3c81d7b6a3726b2b4fb5df0038e3609070fbd8769f308";
		expected.implementation["stream.py"] = "9ff5fa03099f596affd30568b32a58602ae3bb5ef12f4190788fd8aa0681dcfa";
		expected.implementation["predictor.ts"] = "bb2a4447305022ad9e3dc55ede1045e623e5a8cd38779082c3d86caad11cb017";
		expected.implementation["receipts.ts"] = "d5fa2d73f9f839bb6f30bfda0e02d744cd0f8dce4f74847de8a21b0934aacc52";
		expected.implementation["replay.ts"] = "5b7f3be09000844332565d88817f10a66d1a6b2f7821c18b4122612c3f699779";
	} else if (
		pin === "d7f97a2df65f7bf99f11fd076c3a8eb5d1ec1c03bef02b88868bca24616809ad" ||
		pin === "8f8198f867d72c0d97bdaace863d0fe3a3a7ecec99588733756bced65de4a839"
	) {
		expected.implementation["bindings.ts"] = "46e5313969fdddff5de682950d98a9a1668b802601b11821619487310c51ec46";
		expected.implementation["predictor.ts"] = "37754df1b413b7d6cc544de675c69608faa3eab4494976ea32ed3c4ce68e5463";
		expected.implementation["replay.ts"] = "b15a14fc9d7f38affb4699ff6454c3fc0a96d56765d34133b10faad9cf10d013";
		expected.implementation["stream.py"] = "259842950bc79465e75fba4818273561e9c93a96ad3c5d7df9c55c9ddd47c55a";
	}
	assert.deepEqual(manifest, expected, "plan_drift");
	const { policies, budget, cases } = manifest;
	if (manifest.schema === 1 && dataset === "multi") assert.deepEqual(policies, controls, "policy_drift");
	const log = reader(dir, pin, hash("sha256", raw), policies.length, cases.length * repeats, budget.wallMs);
	try {
		const summary =
			manifest.schema === 2
				? scoreHuman(
						dataset,
						archiveFor(dataset),
						cases,
						(arm, i) => unpack(log.read(Math.floor(arm / 2), i), arm % 2 === 0 ? "primary" : "alternate"),
						manifest.policies.flatMap(({ primary, alternate }) => [primary.id, alternate.id]),
					)
				: scoreReplay(dataset, archiveFor(dataset), cases, (arm, i) => {
						const row = log.read(arm, i);
						if (repeats === 2) assert.deepEqual(log.read(arm, i + cases.length), row, "stress_drift");
						return row;
					});
		const { sessions, resumed } = log;
		const peak = sessions.reduce((a, b) => (a.peak.totalKiB > b.peak.totalKiB ? a : b)).peak;
		const retainedBytes = ["manifest.json", "predictions.gz", "seal.json"].reduce(
			(n, f) => n + statSync(join(dir, f)).size,
			0,
		);
		return {
			pin,
			repeats,
			summary,
			usage: {
				...(manifest.schema === 2 && !resumed ? { sessions } : {}),
				// A killed worker cannot settle its final CPU time or high-water mark.
				peakKiB: resumed ? null : Math.max(...sessions.map((s) => s.peakKiB)),
				peak: resumed ? null : peak,
				cpuUs: resumed ? null : sessions.reduce((n, s) => n + s.cpuUs, 0),
				wallMs: resumed ? null : sessions.reduce((n, s) => n + s.wallMs, 0),
				resumedWallMs: log.resumedWallMs ?? null,
				resumed,
				inputBytes: statSync(manifest.path).size,
				runtimeBytes: Math.max(...sessions.map((s) => s.runtimeBytes)),
				workerBytes: Math.max(...sessions.map((s) => s.workerBytes)),
				retainedBytes,
				scoringMs: performance.now() - start,
			},
		};
	} finally {
		log.close();
	}
}
if (import.meta.main) console.log(JSON.stringify(await replay(process.argv[2], process.argv[3]), null, 2));
