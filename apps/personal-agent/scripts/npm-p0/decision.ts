// Judge the two paired runs without consulting a reference patch or a probe in isolation.
export type Diagnostic = { location: string; message: string };
export type Trial =
	| { kind: "unavailable"; reason: string }
	| {
			kind: "checked";
			version: string;
			entry: string;
			load: "pass";
			call: boolean;
			testsPassed: number;
			testExit: number;
			probe: boolean;
	  }
	| {
			kind: "failed";
			version: string;
			entry: string;
			load: "failed";
			diagnostic: Diagnostic;
			probe: boolean;
			testsPassed: number;
	  };

type Verdict =
	| { kind: "unverified"; reason: string }
	| { kind: "not_reproduced" }
	| { kind: "regression"; stage: "load"; diagnostic: Diagnostic };

export function decide(baseline: Trial[], upgrade: Trial[], oldVersion: string, target: string): Verdict {
	if (baseline.length !== 2 || upgrade.length !== 2) return { kind: "unverified", reason: "missing_round" };
	for (const [runs, expected] of [
		[baseline, oldVersion],
		[upgrade, target],
	] as const) {
		for (const row of runs) {
			if (row.kind === "unavailable") return { kind: "unverified", reason: row.reason };
			if (row.version !== expected) return { kind: "unverified", reason: "version_mismatch" };
		}
	}
	if (!baseline.every(passed)) return { kind: "unverified", reason: "baseline_failed" };
	if (upgrade.every(passed)) return { kind: "not_reproduced" };
	const [first, second] = upgrade;
	if (
		first.kind === "failed" &&
		second.kind === "failed" &&
		first.diagnostic.location === second.diagnostic.location &&
		first.diagnostic.message === second.diagnostic.message &&
		first.entry === second.entry
	) {
		return { kind: "regression", stage: "load", diagnostic: first.diagnostic };
	}
	return { kind: "unverified", reason: "inconsistent_or_incomplete_checks" };
}

function passed(row: Trial) {
	return row.kind === "checked" && row.call && row.testsPassed > 0 && row.testExit === 0 && row.probe;
}
