// Verify only the releasable rehearsal and development statistics, without opening custody or labels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { digest } from "../week3-closeout/seal.ts";

const expected = "37b1579e6f6cabe37e5c21e050b502d464c8b98d51ddece2fd5ef059f90185d6";
const dev = "8dc98a67a382c2bc933d7ea7621203e3adbe585c042e6f4ea6989685b9762a36";
type Pair = {
	pair: string;
	changes: { result: string | null; common: boolean; deltaMicroCny: number | null }[];
	planned: Counts;
	common: Counts;
};
type Counts = { cases: number; wins: number; ties: number; losses: number; net: number; deltaMicroCny: number | null };

function check(pairs: Pair[]) {
	for (const p of pairs) {
		for (const subset of ["planned", "common"] as const) {
			const rows = p.changes.filter((r) => subset === "planned" || r.common);
			const count = (result: string) => rows.filter((r) => r.result === result).length;
			const wins = count("win"),
				losses = count("loss");
			const deltaMicroCny = rows.some((r) => r.deltaMicroCny === null)
				? null
				: rows.reduce((n, r) => n + (r.deltaMicroCny ?? 0), 0);
			assert.partialDeepStrictEqual(p[subset], {
				cases: rows.length,
				wins,
				losses,
				ties: count("tie"),
				net: wins - losses,
				deltaMicroCny,
			});
		}
	}
	return pairs.length;
}

export function verifyPublic(dir: string) {
	const read = (name: string, pin: string) => {
		const raw = readFileSync(join(dir, name));
		assert.equal(digest(raw), pin, "public_drift");
		return JSON.parse(raw.toString());
	};
	const manifest = read("checksums.json", expected);
	const plan = read("plan.json", manifest.plan);
	const a = read("static-seal.json", manifest.anchor);
	const b = read("prediction-seal.json", manifest.root);
	assert.equal(b.staticSeal, manifest.anchor);
	const rows = read("static.json", a.results);
	const runs = read("execution.json", b.results);
	assert.equal(plan.tasks.length, 24);
	assert.equal(rows.flatMap((r: { cells: unknown[] }) => r.cells).length, 96);
	assert.equal(runs.flatMap((r: { cells: unknown[] }) => r.cells).length, 48);
	read("results.json", manifest.summary);
	read("ranking.json", manifest.changes);
	const costs = read("costs.json", manifest.costs);
	assert.equal(costs.paid, 0);
	const rehearsal = check(read("pairs.json", manifest.pairs));
	const history = read("development.json", dev);
	for (const k of ["requests", "input", "output", "estimatedMicroCny", "ms"]) {
		assert.equal(
			history.cost.rows.reduce((sum: number, row: Record<string, number>) => sum + row[k], 0),
			history.cost.all[k],
			"cost",
		);
	}
	return { rehearsal, development: check(history.pairs), historical: history.cost.all, formal: null };
}
if (import.meta.main) console.log(verifyPublic(process.argv[2]));
