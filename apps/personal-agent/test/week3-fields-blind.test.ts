import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import { blind, joinVotes } from "../scripts/npm-p0/week3-fields/audit.ts";
import { planned } from "../scripts/npm-p0/week3-fields/dispatch.ts";
import { frozen, root } from "../scripts/npm-p0/week3-fields/source.ts";
import { safeRead } from "../src/tools/project.ts";

const b = await blind();
test("fresh inputs preserve the two treatment arms and price ceiling", async () => {
	const plan = frozen();
	const { items, manifest } = await planned(b.summary.anchor);
	assert.equal(items.length, 6);
	assert.equal(new Set(manifest.exclude.packages).size, 12);
	assert.equal(manifest.exclude.repositories.length, 12);
	assert(items.every((r) => r.source.pool > 0));
	const prior = JSON.parse(safeRead(dirname(root), "claims/wire.json")).exclude;
	for (const name of manifest.exclude.packages) assert(!prior.packages.includes(name));
	for (const repo of manifest.exclude.repositories) assert(!prior.repositories.includes(repo));
	for (const {
		slots: [a, c],
	} of items) {
		assert.deepEqual({ ...a.request, system: [a.request.system, plan.detail].join("\n") }, c.request);
		const input = JSON.parse(a.request.prompt);
		assert.deepEqual(input.lookups, []);
		assert.equal(input.logs, undefined);
		assert.equal(input.verifiedProposal, null);
	}
	assert.equal(b.summary.originals + b.summary.failures.length, 12);
	assert(b.summary.ledger.attempts <= 12);
	assert(b.summary.ledger.estimatedMicroCny + b.summary.ledger.heldMicroCny <= 1800000);
	await assert.rejects(planned("0".repeat(64)), /plan_changed/);
});

test("the blind sheet binds every explanation and hides source, writing arm, predictions and votes", () => {
	const html = safeRead(root, "review.html");
	assert.equal(b.html, html);
	assert(!html.includes(frozen().detail));
	assert(
		!/GLM-|SiliconFlow|scoped|previous|assessment|verdict|type="radio"[^>]*checked|<script src|<form|fields-\d+-/i.test(
			html,
		),
	);
	const cards = [...html.matchAll(/<article [^>]+>([\s\S]*?)<\/article>/g)];
	assert.equal(cards.length, b.predictions.length);
	for (const [i, row] of b.predictions.entries()) {
		const section = cards[i][1].replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
		assert(section.includes(row.choice.explanation) && section.includes(row.ticket));
		assert.equal(section.match(/type="radio"/g)?.length, 3);
	}
	assert.throws(() => joinVotes(b, ""), /signature/);
});

test("rewrites are traceable and structurally identical, with separate blind assessments", () => {
	const controls = b.predictions.filter((r) => r.source === "control");
	assert(controls.length > 0);
	for (const row of controls) {
		const original = b.predictions.find((r) => r.packet === row.parent);
		assert(original?.source === "model" && original.accepted && row.accepted);
		assert.deepEqual({ ...row.choice, explanation: original.choice.explanation }, original.choice);
		assert.notEqual(original.ticket, row.ticket);
		assert.notEqual(original.packet, row.packet);
	}
	// Use unrelated, non-issuable tickets for a denominator test. Never supply owner assessments for the real ballot.
	const predictions = b.predictions.map((r, i) => ({ ...r, ticket: String(i) }));
	const cards = predictions.map(({ ticket, packet }) => ({ ticket, packet }));
	const sheet = "0".repeat(64);
	const fixture = { ...b, predictions, summary: { ...b.summary, cards, sheet } };
	const lines = [
		["第三周开发复核签认", sheet].join(" "),
		...predictions.map((r) => [r.ticket, r.source === "control" ? "冲突" : "证据不足"].join(" ")),
	];
	const { groups } = joinVotes(fixture, lines.join("\n"));
	assert.deepEqual(
		groups.originals.results.map((r) => r.version),
		["previous", "scoped", "claims", "fields"],
	);
	assert.equal(groups.originals.eligibleConflicts, 0);
	assert.equal(groups.controls.eligibleConflicts, controls.length);
	for (const r of groups.originals.results) assert.equal(r.eligible.missedConflicts.value, null);
	assert.throws(() => joinVotes(fixture, lines.slice(0, -1).join("\n")), /incomplete/);
	assert.throws(() => joinVotes(b, lines.join("\n")), /signature/);
});
