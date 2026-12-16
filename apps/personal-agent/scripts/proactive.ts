// Re-run all ten offline acceptance experiments. The archived run is never overwritten.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { baseline } from "./check-durable-baseline.ts";
import {
	detached,
	duplicates,
	insufficient,
	pause,
	persistence,
	personalization,
	projects,
	reopen,
	versions,
} from "./proactive-cases.ts";
import { isolated, request } from "./proactive-fixtures.ts";
import { revocation } from "./proactive-revocation.ts";

const output = process.argv[2] && resolve(process.argv[2]);
if (output) mkdirSync(output, { recursive: true });
const startedAt = new Date().toISOString();
const A = await isolated(persistence);
const B = await isolated(detached);
const C = await isolated(personalization);
const D = await isolated(duplicates);
const E = await isolated(versions);
const F = [await pause("catchUp"), await pause("skip")];
const G = await isolated(projects);
const H = await insufficient();
const I = await revocation();
const J = await isolated(reopen);
assert.deepEqual(J.recovered, J.offline);

// Each row denotes one distinct event within one isolated session. Reopening that session adds no sample.
const rows = [B, C, D, E, ...F, G, ...H, J].flatMap((experiment) => experiment.rows);
const reviews = rows.filter((r) => r.expected === "review");
const summary = {
	persistence: { matched: A.restored.length, total: A.initial.length },
	isolation: { matched: Object.values(A.isolation).filter(Boolean).length, total: Object.keys(A.isolation).length },
	frozenRules: {
		matched: E.actual.filter((row, i) => row.version === E.expected[i].version && row.id === E.expected[i].id).length,
		total: E.expected.length,
	},
	withoutClient: B.rows.filter((r) => r.status === "completed").length,
	redelivery: {
		inputs: D.inputs,
		unique: D.unique,
		tasks: D.tasks,
		reports: D.rows[0].reports,
		notifications: D.rows[0].notifications,
		tools: D.rows[0].tools,
		fauxRequests: D.calls.model,
		remaining: D.rows[0].remaining,
	},
	events: rows.length,
	failed: rows.filter((r) => r.status === "failed").length,
	reports: rows.reduce((n, r) => n + r.reports, 0),
	expectedNotifications: rows.filter((r) => r.expected === "notify").length,
	notifications: rows.reduce((n, r) => n + r.notifications, 0),
	duplicates: rows.reduce((n, r) => n + Math.max(0, r.notifications - 1), 0),
	missing: rows.filter((r) => r.expected === "notify" && !r.notifications).length,
	unexpected: rows.filter((r) => r.expected !== "notify" && r.notifications > 0).length,
	review: {
		matched: reviews.filter((r) => r.pending === 1 && r.impact === "uncertain").length,
		total: reviews.length,
	},
	recovery: { offline: J.offline.length, admitted: J.recovered.length },
	revocation: {
		points: I.length,
		unauthorized: I.reduce((n, r) => n + r.after.files + r.after.http + r.after.model + r.after.exposed, 0),
	},
	latencyMs: { samples: 1, scheduledToAdmission: B.scheduleMs, admissionToPublished: B.executionMs },
	byProvider: ["rules", "faux"].map((provider) => {
		const group = rows.filter((r) => r.provider === provider);
		return {
			provider,
			events: group.length,
			attempts: group.reduce((n, r) => n + r.modelAttempts, 0),
			notifications: group.reduce((n, r) => n + r.notifications, 0),
		};
	}),
};
const result = {
	startedAt,
	endedAt: new Date().toISOString(),
	baseline,
	request,
	summary,
	A,
	B,
	C,
	D,
	E,
	F,
	G,
	H,
	I,
	J,
};
if (output) {
	const path = join(output, "results.json");
	writeFileSync(path, `${JSON.stringify(result, null, "\t")}\n`, { flag: "wx" });
	console.log(path);
}
console.log(G.message);
console.log(JSON.stringify(summary, null, 2));
