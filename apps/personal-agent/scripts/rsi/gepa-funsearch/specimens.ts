// Synthetic protocol drills reuse development templates. Renaming projects does not establish independent evidence.
import { hash } from "node:crypto";
import { development } from "./development.ts";
import { checkRoster, firstArm, type Roster, type TrialCase } from "./independence.ts";
import type { Sample } from "./practice.ts";

export type Scenario = "pass" | "regression" | "small" | "transfer-tie" | "missing";

/** Missing authorization is simulated by the caller, leaving all inputs and denominators intact. */
export function specimens(scenario: Scenario) {
	const excluded = new Set<string>();
	let serial = 0;
	function project({ input, category, expected }: Sample): Sample {
		excluded.add(input.client.snapshot);
		// Replace the scope with one of equal length to preserve exact call columns.
		const name = input.name.replace("@synthetic/", `@trial-${String(++serial).padStart(3, "0")}/`);
		const [file] = input.client.files;
		const source = file.source.replaceAll(input.name, name);
		const client = { ...input.client, files: [{ ...file, source }], snapshot: hash("sha256", source) };
		const calls = expected.calls.map((call) => ({ ...call, entry: call.entry.replace(input.name, name) }));
		return { input: { ...input, name, client }, category, expected: { ...expected, calls } };
	}

	const practice = development(1, "practice");
	const left = development(1, "evaluation");
	const right = development(2, "evaluation");
	// One existing hit, then two examples each of var, aliases and late calls. The patched
	// module in practice[2] exposes the unsafe direct binding in the regression scenario.
	const gains = [left[4], left[5], left[7], right[4], right[5], right[7]];
	if (scenario === "small") gains.pop();
	const a = [practice[0], practice[2], left[3], ...gains].map(project);

	const training = [...development(2, "practice"), practice[7]];
	const hidden = development(2, "selection");
	const positive = scenario === "transfer-tie" ? hidden[4] : hidden[5];
	const windows = [
		{ start: 10, end: 20, groups: 3 },
		{ start: 20, end: 30, groups: 3 },
	];
	const schedule = windows.flatMap(({ start, groups }, window) =>
		Array.from({ length: groups }, (_, i) => ({ window, at: start + 2 * i })),
	);
	const b = schedule.map(() => ({
		practice: training.map(project),
		evaluation: [hidden[0], hidden[2], positive].map(project),
	}));
	const seed = id("order");
	const roster: Roster = {
		excluded: [...excluded],
		a: {
			holdout: id("A"),
			window: { start: 0, end: 10 },
			quota: { positive: gains.length + 1, ordinary: 1, boundary: 1 },
			cases: cases(a, 1),
		},
		b: {
			holdout: id("B"),
			seed,
			windows,
			practice: { positive: 6, ordinary: 1, boundary: 2 },
			evaluation: { positive: 1, ordinary: 1, boundary: 1 },
			groups: schedule.map(({ window, at }, i) => ({
				id: id(`group/${i}`),
				window,
				first: firstArm(seed, i),
				practice: cases(b[i].practice, at),
				evaluation: cases(b[i].evaluation, at + 1),
			})),
		},
	};
	checkRoster(roster);
	return { roster, a, b };
}

function id(value: string) {
	return hash("sha256", `synthetic-drill/${value}`);
}

// These provenance fields exercise roster validation only. The snapshot is the actual generated source digest.
function cases(samples: Sample[], at: number): TrialCase[] {
	return samples.map(({ input: { name, client }, category }) => ({
		snapshot: client.snapshot,
		upstream: id(`upstream/${name}`),
		repository: id(`repository/${name}`),
		lineage: id(`lineage/${name}`),
		source: id(`source/${client.snapshot}`),
		releasePair: id(`release/${name}`),
		category,
		at,
	}));
}
