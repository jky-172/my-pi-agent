// Apply an archived control or a bounded human rule to a single public project.
import assert from "node:assert/strict";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { compareApi, type Mode } from "../../../src/analysis/package-api.ts";
import { commonCalls, reorder } from "../../../src/evolution/static.ts";
import { type Action, actions, type Input, type Observation, type Policy } from "../policy.ts";
import { bindingFacts } from "./bindings.ts";
import { frozenProgram, withProject } from "./project.ts";
import { pairOrders, type Rule, readRule } from "./rules.ts";

type Control = { dataset: "dev45" | "multi"; policy: Policy; rule?: Rule };

export function readControl(line: string): Control {
	const control: { dataset: Control["dataset"]; policy: Policy; rule?: unknown } = JSON.parse(line);
	const { dataset, policy } = control;
	assert(dataset === "dev45" || dataset === "multi");
	if (Object.hasOwn(control, "rule")) {
		assert.deepEqual(Object.keys(control).sort(), ["dataset", "rule"]);
		return {
			dataset,
			policy: { commonJsCalls: true, formatRisk: dataset === "multi", releaseOrder: false },
			rule: readRule(control.rule),
		};
	}
	assert.deepEqual(Object.keys(control).sort(), ["dataset", "policy"]);
	assert.deepEqual(Object.keys(policy).sort(), [...actions].sort());
	for (const enabled of Object.values(policy)) assert.equal(typeof enabled, "boolean");
	if (dataset === "dev45") assert(!policy.releaseOrder && !policy.formatRisk);
	else assert(actions.filter((action) => policy[action]).length <= 2);
	return { dataset, policy };
}

export function predict(line: string, { dataset, policy, rule }: Control): Observation {
	const input: Input = JSON.parse(line);
	assert.deepEqual(Object.keys(input).sort(), ["after", "before", "bodies", "client", "name"]);
	const { name, client, before, after, bodies } = input;
	const applicable: Action[] = [];
	const { scan, formatLoads } = withProject(() => {
		const scan = scanClient(name, client);
		if (dataset === "multi" && scan.locations.length && bodies.some((body) => body.trim()))
			applicable.push("releaseOrder");
		let formatLoads: Set<string> | undefined;
		if (scan.gaps.includes("require")) {
			applicable.push("commonJsCalls");
			if (dataset === "multi") applicable.push("formatRisk");
			if (policy.commonJsCalls || policy.formatRisk) {
				// Only the archived bundle constructs a second full checker for CommonJS.
				if (!rule) global.gc?.();
				const { calls, loads } = commonCalls(name, client);
				if (policy.commonJsCalls) for (const call of calls) scan.locations.push(call);
				if (policy.formatRisk) formatLoads = loads;
			}
		}
		// The original gap detector skips class base expressions, which may themselves call require().
		if (rule?.bindings.length) {
			const project = frozenProgram(client.files.filter((f) => !f.file.endsWith(".json")));
			const known = new Set(scan.locations.map((s) => s.id));
			for (const { kind, call } of bindingFacts(name, client, project)) {
				if (!rule.bindings.includes(kind) || known.has(call.id)) continue;
				known.add(call.id);
				scan.locations.push(call);
			}
		}
		return { scan, formatLoads };
	});
	const left = new Map(before);
	const right = new Map(after);
	const deltas: ReturnType<typeof compareApi>[] = [];
	function add(entry: string, mode: Mode) {
		if (!deltas.some((d) => d.entry === entry && d.mode === mode))
			deltas.push(compareApi(name, entry, mode, left, right));
	}
	for (const site of scan.locations) if (site.mode !== "unknown") add(site.entry, site.mode);
	const sites = rank(scan, deltas).ranked;
	let risk = false;
	if (formatLoads) {
		for (const entry of formatLoads) add(entry, "require");
		risk = deltas.some(
			(d) =>
				formatLoads.has(d.entry) &&
				d.mode === "require" &&
				d.before.format === "commonjs" &&
				d.after.format === "esm",
		);
	}
	if (rule) return { ...pairOrders(sites, rule), applicable, risk };
	if (!policy.releaseOrder || !sites.length) return { sites, applicable, risk };
	const { ids } = reorder({ pool: sites, bodies });
	const byId = new Map(sites.map((site) => [site.id, site]));
	const ordered = ids.map((id) => {
		const site = byId.get(id);
		assert(site, "pool_changed");
		return site;
	});
	return { sites: ordered, applicable, risk };
}
