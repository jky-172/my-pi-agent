// A repository can occur on either side of an upgrade. Exclude the entire connected group.
import assert from "node:assert/strict";

export type Coordinate = {
	id: string;
	repo: string;
	upstream: string;
	package: string;
	from: string;
	to: string;
	migration?: string;
	exposure: "known" | "development" | "metadata";
};

/** Resolve repository and migration transitivity before checking any member for contamination. */
export function groupUpgrades(
	rows: Coordinate[],
	prior: { repositories: Set<string>; packages: Set<string>; searchIds?: Set<string> },
) {
	assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "duplicate_id");
	const names = rows.map((r) => ({
		repo: r.repo.toLowerCase(),
		upstream: r.upstream.toLowerCase(),
		name: r.package.toLowerCase(),
	}));
	const groups = rows.map((_, i) => i);
	for (const [i, left] of rows.entries()) {
		const a = names[i];
		assert(a.repo && a.upstream && a.name, "missing_coordinate");
		for (let j = 0; j < i; j++) {
			const b = names[j],
				right = rows[j];
			const shared =
				a.repo === b.repo || a.upstream === b.upstream || a.repo === b.upstream || a.upstream === b.repo;
			const migration =
				(left.migration && left.migration === right.migration) ||
				(a.name === b.name && left.from === right.from && left.to === right.to);
			if ((shared || migration) && groups[i] !== groups[j]) {
				// Preserve the first observed ID when a later row bridges two existing groups.
				const first = Math.min(groups[i], groups[j]),
					other = Math.max(groups[i], groups[j]);
				for (let k = 0; k <= i; k++) if (groups[k] === other) groups[k] = first;
			}
		}
	}
	const excluded = new Set<number>();
	const sources = rows.map((row, i) => {
		const { repo, upstream, name } = names[i];
		const reasons: string[] = [];
		if (row.exposure !== "metadata") reasons.push(row.exposure);
		if (prior.searchIds?.has(row.id)) reasons.push("development_search");
		if (prior.repositories.has(repo)) reasons.push("prior_client");
		if (prior.repositories.has(upstream)) reasons.push("prior_upstream");
		if (prior.packages.has(name)) reasons.push("prior_package");
		if (reasons.length) excluded.add(groups[i]);
		return reasons;
	});
	return rows.map(({ id }, i) => ({
		id,
		group: rows[groups[i]].id,
		reasons: sources[i],
		developmentOnly: excluded.has(groups[i]),
	}));
}

/** Select pending metadata in registration order. No answer, prediction, or execution can fill a slot. */
export function pendingSlots(candidates: Coordinate[], grouping: ReturnType<typeof groupUpgrades>) {
	const counts = new Map<string, number>();
	const chosen: { id: string; group: string }[] = [];
	assert.equal(new Set(candidates.map((row) => row.id)).size, candidates.length, "duplicate_candidate");
	for (const row of candidates) {
		const membership = grouping.find((g) => g.id === row.id);
		assert(membership, "unknown_group");
		const library = row.upstream.toLowerCase();
		const count = counts.get(library) ?? 0;
		if (row.exposure !== "metadata" || membership.developmentOnly || count === 3) continue;
		counts.set(library, count + 1);
		chosen.push({ id: row.id, group: membership.group });
		if (chosen.length === 24) break;
	}
	const slots = Array.from({ length: 24 }, (_, i) => ({ slot: i + 1, candidate: chosen[i] ?? null }));
	return {
		slots,
		libraries: Object.fromEntries(counts),
		filled: chosen.length,
		vacancies: slots.length - chosen.length,
		missingLibraries: Math.max(0, 8 - counts.size),
	};
}
