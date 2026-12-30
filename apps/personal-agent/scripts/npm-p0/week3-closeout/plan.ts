// Project an answer-free 24-task execution plan, with static and public-log phases kept separate.
import assert from "node:assert/strict";
import type { Candidate } from "./screen.ts";

export type Settings = {
	environment: string;
	commands: string;
	oldPackage: string;
	newPackage: string;
	releases: string;
};
export type Input = ReturnType<typeof input>;
export type Budget = {
	batch: string;
	model: string;
	quotedAt: string;
	expires: string;
	maxInputTokens: number;
	inputMicroPerMillion: number;
	outputMicroPerMillion: number;
	capMicroCny: number;
};
export const model = "siliconflow/zai-org/GLM-5.3-Flash";
export const limits = { requests: 4, tools: 8, outputTokens: 2048, modelMs: 300000, roundMs: 600000, rounds: 4 };

export function input(c: Candidate, settings: Settings) {
	return {
		caseId: c.id,
		repo: c.repo,
		sha: c.sha,
		package: c.package,
		from: c.from,
		to: c.to,
		cutoff: c.cutoff,
		sourceDigest: c.sourceDigest,
		oldLock: c.oldLock,
		targetLock: c.targetLock,
		check: c.check,
		checkDigest: c.checkDigest,
		oldIntegrity: c.oldIntegrity,
		targetIntegrity: c.targetIntegrity,
		environment: settings.environment,
		commands: settings.commands,
		oldPackage: settings.oldPackage,
		newPackage: settings.newPackage,
		releases: settings.releases,
	};
}

/** Build the only permitted cell layout. No label, custody path or private evidence enters a cell. */
export function plan(batch: string, ids: string[]) {
	const access = {
		A: ["source", "named", "releases", "proposal"],
		B: ["source", "packages"],
		C: ["source", "packages", "pool", "proposal", "releases"],
		D: ["source", "log"],
		E: ["source", "packages", "pool", "proposal", "releases", "log"],
		R: ["source", "packages", "pool", "releases"],
	};
	function cell(caseId: string, group: keyof typeof access) {
		return {
			caseId,
			group,
			phase: group === "D" || group === "E" ? "public" : "static",
			fields: access[group],
			tools: group === "C" ? ["find_call_usage"] : [],
		};
	}
	return {
		batch,
		model,
		limits,
		cells: ids.flatMap((id) => (["A", "B", "C", "D", "E"] as const).map((g) => cell(id, g))),
		rules: ids.map((id) => cell(id, "R")),
	};
}

export function validateRoster(rows: Input[], queue: Candidate[]) {
	assert.equal(rows.length, 24, "case_count");
	assert.equal(new Set(rows.map((r) => r.caseId)).size, 24, "duplicate_id");
	const approved = rows.map((r) => {
		const c = queue.find((c) => c.id === r.caseId);
		assert(c, "unregistered");
		assert.deepEqual(r, input(c, r), "input_projection");
		assert(c.exposure === "metadata", "exposed");
		for (const key of ["commands", "environment", "oldPackage", "newPackage", "releases"] as const)
			assert.match(r[key], /^[a-f0-9]{64}$/, "material_digest");
		return c;
	});
	assert.deepEqual(
		approved,
		queue.filter((c) => rows.some((r) => r.caseId === c.id)),
		"registration_order",
	);
	const libraries = Map.groupBy(approved, (c) => c.upstream.toLowerCase());
	assert(libraries.size >= 8 && [...libraries.values()].every((list) => list.length <= 3), "library_quota");
	return libraries.size;
}

/** Account for all requests including retries. Quotes and authorization are bound to this batch. */
export function reserve(b: Budget, batch: string, now: number) {
	assert.equal(b.batch, batch, "old_authorization");
	assert.equal(b.model, model, "model");
	assert(Date.parse(b.quotedAt) <= now && now < Date.parse(b.expires), "quote_time");
	for (const n of [b.maxInputTokens, b.inputMicroPerMillion, b.outputMicroPerMillion, b.capMicroCny])
		assert(Number.isSafeInteger(n) && n > 0, "budget_field");
	const cost = b.maxInputTokens * b.inputMicroPerMillion + limits.outputTokens * b.outputMicroPerMillion;
	assert(Number.isSafeInteger(cost), "invalid_cost");
	const total = 24 * limits.requests * Math.ceil(cost / 1000000);
	assert(total <= b.capMicroCny, "budget_exceeded");
	return total;
}
