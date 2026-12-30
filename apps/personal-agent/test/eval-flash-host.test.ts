// Check invariants of the post-hoc Flash replay without setting target scores on the development set.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { replayFlashHost } from "../scripts/evaluation/flash-host.ts";
import { sha } from "../scripts/evaluation/inputs.ts";

const archive = join(import.meta.dirname, "../experiments/glm-53-flash");

test("each host reuses the same Flash predictions and keeps unresolved claims separate", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network forbidden"));
	const result = await replayFlashHost(archive);
	assert.equal(result.mode, "posthoc");
	assert.equal(result.modelRequests, 0);
	for (const batch of ["extraction", "diagnostic"] as const)
		assert.equal(result.attemptsSha256[batch], sha(readFileSync(join(archive, batch, "attempts.jsonl"), "utf8")));
	for (const name of ["diagnostic", "baseline", "optimized"] as const) {
		const versions = result[name];
		assert.deepEqual(
			versions.map((r) => r.version),
			["clauses-1", "clauses-2", "clauses-3"],
		);
		const batch = name === "diagnostic" ? "diagnostic" : "extraction";
		const saved = JSON.parse(readFileSync(join(archive, batch, "pairs.json"), "utf8"))[name];
		for (const [i, key] of ["legacy", "revised"].entries()) {
			assert.deepEqual([versions[i].hits, versions[i].lost], [saved[key].hits, saved[key].lost]);
			assert.deepEqual(
				versions[i].rows.map((r) => r.id),
				saved[key].rows.map((r: { id: string }) => r.id),
			);
		}
		for (const item of versions) {
			assert.equal(item.inputs, name === "diagnostic" ? 9 : 10);
			assert.equal(
				item.rows.some((r) => r.id === "execa"),
				name !== "diagnostic",
			);
			assert.equal(item.parsed, item.rows.filter((r) => r.status === "completed").length);
			assert.equal(item.hits, item.raw.tp);
			assert(item.lost <= item.hits);
			assert.equal(item.falseRejectionRate, item.hits ? item.lost / item.hits : null);
			assert.deepEqual(item.raw, versions[0].raw);
			assert.deepEqual(
				item.rows.map((r) => r.raw),
				versions[0].rows.map((r) => r.raw),
			);
			for (const arm of ["raw", "checked"] as const) {
				assert.equal(item[arm].tp + item[arm].fn, item.targets);
				for (const metric of ["tp", "fp", "fn", "unscored"] as const) {
					assert.equal(
						item[arm][metric],
						item.rows.reduce((n, r) => n + r[arm][metric], 0),
					);
					assert.equal(
						item[arm][metric],
						item.groups.reduce((n, g) => n + g[arm][metric], 0),
					);
				}
			}
			assert.equal(item.sealed.status, "not_run");
			assert(item.locations.length > 0);
			for (const excerpt of item.locations) {
				assert.equal(excerpt.impact, "uncertain");
				for (const locations of [excerpt.raw, excerpt.checked]) {
					if (!locations) continue;
					assert(locations.hits <= excerpt.witnesses);
					assert(locations.hits <= locations.sites.length);
				}
			}
		}
	}
	assert.equal(network.mock.callCount(), 0);
});

test("historical verifier drift prevents the new Flash comparison", async (t) => {
	const network = t.mock.method(globalThis, "fetch", () => assert.fail("network forbidden"));
	const root = mkdtempSync(join(tmpdir(), "pa-flash-host-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
	for (const batch of ["extraction", "diagnostic"])
		cpSync(join(archive, batch), join(root, batch), { recursive: true });
	const path = join(root, "diagnostic", "pairs.json");
	const pairs = JSON.parse(readFileSync(path, "utf8"));
	pairs.diagnostic.revised.lost++;
	writeFileSync(path, JSON.stringify(pairs));
	await assert.rejects(replayFlashHost(root), { code: "ERR_ASSERTION" });
	assert.equal(network.mock.callCount(), 0);
});
