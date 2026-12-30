// Construct a synthetic registration separately from the custodian's trusted submission path.
import assert from "node:assert/strict";
import { checkRoster, type TrialCase } from "./independence.ts";
import type { Sample } from "./practice.ts";
import { checkRegistration, pinOf, protocol, type Registration } from "./registration.ts";
import { humanPairs, type Rule } from "./rules.ts";
import type { Scenario, specimens } from "./specimens.ts";

/** Generate a fully bound exercise with a controlled H. Neither the roster nor H is a development finding. */
export function exampleRegistration(
	{ roster, a, b }: ReturnType<typeof specimens>,
	worker: string,
	scenario: Scenario,
): Registration {
	checkRoster(roster);
	const policy = protocol();
	const human = humanPairs[0].primary.rule;
	const learned: Rule =
		scenario === "regression" ? humanPairs[1].primary.rule : { bindings: ["var", "alias"], order: "callsFirst" };
	const menu = humanPairs.flatMap(({ primary, alternate }) => [primary, alternate]);
	const registered: Registration = {
		version: "independent-gepa/v1",
		kind: "synthetic",
		worker,
		protocol: pinOf(policy),
		roster: pinOf(roster),
		a: bind(a, roster.a.cases),
		b: bind(
			b.flatMap((group) => [...group.practice, ...group.evaluation]),
			roster.b.groups.flatMap((group) => [...group.practice, ...group.evaluation]),
		),
		development: {
			archive: pinOf("synthetic-selection-no-training"),
			humanMinutes: 0,
			wallMs: 0,
			microCny: 0,
			candidates: [...new Set([...menu.map(({ rule }) => pinOf(rule)), pinOf(learned)])],
			selection: menu.map(({ id }) => ({ id, knownTop3: 0, knownSites: 0, regressed: false })),
		},
		human,
		learned,
		inherited: ["var", "alias", "order", "direct"],
	};
	checkRegistration(registered);
	return registered;
}

function bind(samples: Sample[], cases: TrialCase[]) {
	assert.equal(samples.length, cases.length, "case_quota");
	for (const [index, { input, category }] of samples.entries()) {
		assert.equal(input.client.snapshot, cases[index].snapshot, "snapshot_drift");
		assert.equal(category, cases[index].category, "category_drift");
	}
	return {
		inputs: pinOf(samples.map((s) => s.input)),
		labels: pinOf(
			samples.map((s) => ({ snapshot: s.input.client.snapshot, category: s.category, expected: s.expected })),
		),
	};
}
