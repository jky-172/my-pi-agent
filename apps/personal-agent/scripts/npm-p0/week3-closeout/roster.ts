// Resolve aliases, forks and observed development overlap before presenting any slots for human review.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pendingSlots } from "../week3/screen-groups.ts";
import { batch, firstRound, rebuild, sha } from "./screen.ts";

type Identity = {
	name: string;
	current?: string;
	id?: number;
	template?: string;
	parent?: string;
	root?: string;
	fork?: boolean;
};
type Source = ReturnType<typeof firstRound>;

function metadata(name: string) {
	return readFileSync(join(batch, name), "utf8");
}

function identities(round: number) {
	const files = ["identity.jsonl"];
	if (round === 2) files.push("identity-2.jsonl");
	const rows: Identity[] = files.flatMap((f) =>
		metadata(f)
			.trimEnd()
			.split(/\r?\n/)
			.map((s) => JSON.parse(s)),
	);
	const redirect: Identity = JSON.parse(metadata("redirect.json"));
	assert.equal(redirect.id, 46092465);
	return new Map([...rows, redirect].map((r) => [r.name.toLowerCase(), r]));
}

export function overlap() {
	const prior: { repo: string; blobs: string[] } = JSON.parse(metadata("prior-tree.json"));
	const sample: { id: string; sha: string; blobs: string[]; truncated: boolean }[] = JSON.parse(
		metadata("overlap.json"),
	);
	return sample.map((item) => {
		assert(!item.truncated && item.blobs.length);
		const ids = new Set(item.blobs);
		return {
			id: item.id,
			sha: item.sha,
			files: item.blobs.length,
			prior: prior.repo,
			shared: prior.blobs.filter((b) => ids.has(b)).length,
			peers: sample
				.filter((b) => b.id !== item.id)
				.map((b) => ({ id: b.id, common: b.blobs.filter((x) => ids.has(x)).length }))
				.filter((b) => b.common > 0),
		};
	});
}

export function allocate(source: Source) {
	const aliases = identities(source.summary.rounds);
	const match = overlap();
	const candidates = source.queue;
	const legacy = JSON.parse(metadata("../../week-3/screen/handoff-v2.json"));
	const used = new Set<string>(legacy.exposure.repositories);
	for (const id of source.history.later) if (id.repo) used.add(id.repo);
	for (const item of legacy.development) {
		used.add(item.repo.toLowerCase());
		used.add(item.upstream.toLowerCase());
	}
	const prior = JSON.parse(metadata("../../../flash-200/history.json"));
	for (const name of prior.repositories) used.add(name.toLowerCase());
	for (const row of [
		...JSON.parse(metadata("../../../flash-200/screening.json")).screening,
		...JSON.parse(metadata("../../../flash-c8-200/screening.json")).rows,
	])
		used.add(row.repository.toLowerCase());
	const holds = new Map<string, string>();
	const roots = new Map<string, string>();
	const blocked = new Set<string>();
	const groups = source.groups;
	const group = (id: string) => {
		const membership = groups.find((g) => g.id === id);
		assert(membership);
		return membership.group;
	};
	for (const c of candidates) {
		const conflicts = match.find((r) => r.id === c.id);
		if (conflicts) {
			assert.equal(conflicts.sha, c.sha);
			if (conflicts.shared && used.has(conflicts.prior)) holds.set(c.id, "development_tree_overlap");
		}
		for (const name of [c.repo, c.upstream]) {
			const ref = aliases.get(name.toLowerCase());
			if (!ref?.current || !ref.id) {
				holds.set(c.id, "identity_unresolved");
				continue;
			}
			for (const alias of [ref.current, ref.root, ref.parent, ref.template]) {
				if (alias && used.has(alias.toLowerCase())) holds.set(c.id, "development_alias");
			}
			const root = (ref.root ?? ref.current).toLowerCase();
			const priorGroup = roots.get(root);
			if (priorGroup && priorGroup !== group(c.id)) {
				blocked.add(priorGroup);
				holds.set(c.id, "cross_group_alias");
			}
			roots.set(root, group(c.id));
		}
		if (holds.has(c.id)) blocked.add(group(c.id));
	}
	const seen = new Set<string>();
	const queue = candidates.filter((c) => {
		if (blocked.has(group(c.id))) {
			if (!holds.has(c.id)) holds.set(c.id, "group_suspended");
			return false;
		}
		const ref = aliases.get(c.repo.toLowerCase());
		assert(ref?.current);
		const key = (ref.root ?? ref.current).toLowerCase();
		if (seen.has(key)) {
			holds.set(c.id, "same_downstream_origin");
			return false;
		}
		seen.add(key);
		return true;
	});
	const handoff = pendingSlots(queue, groups);
	const audit = source.audit.map((row) => {
		const hold = holds.get(row.id);
		if (hold) return { ...row, reason: hold };
		if (!queue.some((c) => c.id === row.id)) return row;
		return { ...row, reason: handoff.slots.some((s) => s.candidate?.id === row.id) ? "pending" : "reserve" };
	});
	const counts = Map.groupBy(queue, (c) => c.upstream);
	const capacity = [...counts.values()].reduce((n, rows) => n + Math.min(3, rows.length), 0);
	const summary = {
		reviewed: audit.length,
		metadata: source.queue.length,
		libraries: counts.size,
		capacity,
		queued: queue.length,
		filled: handoff.filled,
		vacancies: handoff.vacancies,
		reserve: queue.length - handoff.filled,
		holds: holds.size,
		reasons: Object.fromEntries([...Map.groupBy(audit, (r) => r.reason)].map(([key, rows]) => [key, rows.length])),
	};
	return { summary, audit, groups, handoff, queue, match };
}

export function roster() {
	const initial = allocate(firstRound());
	assert(initial.summary.capacity < 30 || initial.summary.libraries < 8, "stop_rule");
	const next = rebuild(2);
	const files = next.files;
	for (const name of [
		"overlap.json",
		"prior-tree.json",
		"redirect.json",
		"identity.jsonl",
		"identity-2.jsonl",
		"queue.json",
	])
		files[name] = sha(metadata(name));
	return { initial: initial.summary, files, ...allocate(next) };
}

if (import.meta.main) {
	const [mode] = process.argv.slice(2);
	if (mode === "initial") console.log(allocate(firstRound()).summary);
	else if (mode === "metadata") console.log(JSON.stringify(rebuild(2).queue.map((c) => [c.repo, c.upstream])));
	else {
		assert.equal(mode, "verify");
		const result = roster();
		assert.deepEqual(JSON.parse(metadata("handoff.json")), result);
		console.log(result.summary);
	}
}
