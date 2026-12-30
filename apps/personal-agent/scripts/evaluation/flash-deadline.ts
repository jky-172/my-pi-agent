// Exercise the production request timers against identical synthetic progress, without a provider.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { flashModel, requestDeadline, settings } from "../../src/agent/model.ts";

const probes = [
	{ name: "baseline", updates: [1, 2], finish: 60000, expected: "expired", ms: 45000 },
	{ name: "optimized", updates: [1, 2], finish: 60000, expected: "completed", ms: 60000 },
	{ name: "silent", updates: [], finish: null, expected: "expired", ms: 45000 },
	{ name: "duplicate", updates: [1, 1, 1], finish: null, expected: "expired", ms: 65000 },
	{ name: "hard", updates: [1, 2, 3, 4], finish: null, expected: "expired", ms: 90000 },
];
type Probe = (typeof probes)[number];
type Timing = {
	name: string;
	updates: { ms: number; output: number }[];
	outcome: "completed" | "expired";
	durationMs: number;
};

function measure(probe: Probe) {
	const config = settings("siliconflow", "prepared", {
		PA_MODEL_ID: flashModel,
		PA_GLM_POLICY: probe.name === "baseline" ? "baseline" : "optimized",
	});
	return new Promise<Timing>((resolve, reject) => {
		const start = performance.now();
		const elapsed = () => Math.round(performance.now() - start);
		const updates: Timing["updates"] = [];
		const handles: NodeJS.Timeout[] = [];
		const deadline = requestDeadline(config, () => finish("expired"));
		function close() {
			deadline.close();
			for (const timer of handles) clearTimeout(timer);
		}
		function finish(outcome: Timing["outcome"]) {
			close();
			resolve({ name: probe.name, updates, outcome, durationMs: elapsed() });
		}
		for (const [i, output] of probe.updates.entries())
			handles.push(
				setTimeout(
					() => {
						updates.push({ ms: elapsed(), output });
						deadline.progress(output);
					},
					20000 * (i + 1),
				),
			);
		if (probe.finish !== null) handles.push(setTimeout(() => finish("completed"), probe.finish));
		handles.push(
			setTimeout(() => {
				close();
				reject(new Error("missing_deadline"));
			}, 100000),
		);
	});
}

export function verifyTimings(rows: Timing[]) {
	assert.equal(rows.length, probes.length);
	for (const [i, row] of rows.entries()) {
		const probe = probes[i];
		assert.equal(row.name, probe.name);
		assert.equal(row.outcome, probe.expected);
		assert.deepEqual(
			row.updates.map((u) => u.output),
			probe.updates,
		);
		for (const [j, u] of row.updates.entries()) assert(Math.abs(u.ms - (j + 1) * 20000) < 2000);
		assert(Math.abs(row.durationMs - probe.ms) < 3000);
	}
	return rows;
}

if (import.meta.main) {
	const [path, ...extra] = process.argv.slice(2);
	assert(path && !extra.length, "Expected a new JSON file");
	const rows = verifyTimings(await Promise.all(probes.map(measure)));
	writeFileSync(path, `${JSON.stringify(rows, null, 2)}\n`, { flag: "wx" });
	console.table(rows);
}
