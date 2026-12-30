// Join archived public coordinates to historical contacts before preparing any review forms.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../../../src/evolution/validation.ts";
import { groupUpgrades } from "../../npm-p0/week3/screen-groups.ts";
import { windowFor } from "../../npm-p0/week4/releases.ts";
import { encode, filePin, put, read, seal } from "../archive.ts";
import type { Input } from "../policy.ts";

type Contacts = {
	status: "partial_development_contacts_only";
	prs: { repo: string; url: string }[];
	refs: { repo: string; upstream: string; packageName: string; sourceDigest?: string; sha: string }[];
	aliases: string[];
	identities: { name?: string; current?: string }[];
};
type Side = { sha: string; archive: string; lock: string; integrity: string };
type Material = Parameters<typeof windowFor>[0] &
	Pick<Input, "client" | "before" | "after"> & {
		url: string;
		repo: string;
		origin: string;
		sides: [Side, Side];
		pages: Parameters<typeof windowFor>[1];
		gap: string | null;
	};

export function identify(row: Material) {
	const { client, repo, origin, upstream, url, sides } = row;
	assert.match(client.snapshot, /^[a-f0-9]{64}$/);
	assert.equal(client.snapshot, sides[0].archive);
	const source = hash(encode(client.files.map((f) => hash(f.source)).sort()));
	const provenance = {
		id: hash(url.toLowerCase()),
		lineage: hash(`origin/${origin.toLowerCase()}`),
		source,
		repository: hash(`repo/${repo.toLowerCase()}`),
		releasePair: hash(encode([row.package.toLowerCase(), row.from, row.to])),
	};
	const keys = [
		...Object.values(provenance),
		...sides.flatMap((s) => [s.sha, s.archive]),
		...[repo, origin, upstream].map((r) => `repo/${r.toLowerCase()}`),
	];
	return { provenance, keys };
}

export function classify(rows: Material[], contacts: Contacts) {
	assert.equal(contacts.status, "partial_development_contacts_only");
	assert(contacts.prs.length && contacts.refs.length, "missing_contacts");
	const repositories = new Set(
		[
			...contacts.prs.map((p) => p.repo),
			...contacts.aliases,
			...contacts.refs.flatMap((r) => [r.repo, r.upstream]),
			...contacts.identities.flatMap((r) => [r.name, r.current]),
		]
			.filter((s): s is string => !!s)
			.map((r) => r.toLowerCase()),
	);
	const packages = new Set(contacts.refs.map((r) => r.packageName.toLowerCase()));
	const exposed = new Set([
		...contacts.prs.map((p) => hash(p.url.toLowerCase())),
		...contacts.refs.flatMap((r) => [r.sha, r.sourceDigest]),
	]);
	const candidates = rows.map(identify);
	const groups = groupUpgrades(
		rows.map((row, i) => ({
			...row,
			id: String(i),
			migration: candidates[i].provenance.source,
			exposure: "metadata",
		})),
		{ repositories, packages },
	);
	// A shared template or renamed origin can bridge two otherwise disjoint repository groups.
	const owners = new Map<string, number[]>();
	const keys = candidates.map((c, i) => [...c.keys, `group/${groups[i].group}`]);
	for (const [i, list] of keys.entries())
		for (const key of list) {
			const indexes = owners.get(key) ?? [];
			indexes.push(i);
			owners.set(key, indexes);
		}
	const reasons = groups.map((g, i) => {
		const why = new Set(g.reasons);
		if (repositories.has(rows[i].origin.toLowerCase())) why.add("prior_origin");
		if (keys[i].some((key) => exposed.has(key))) why.add("prior_material");
		return why;
	});
	const visited = new Set<number>();
	for (const i of rows.keys()) {
		if (visited.has(i)) continue;
		const connected = new Set([i]);
		for (const index of connected)
			for (const key of keys[index]) for (const neighbor of owners.get(key) ?? []) connected.add(neighbor);
		const contaminated = [...connected].some((j) => reasons[j].size);
		for (const j of connected) {
			visited.add(j);
			if (contaminated) reasons[j].add("development_group");
			if (connected.size > 1) reasons[j].add("shared_group");
		}
	}
	return candidates.map(({ provenance }, i) => ({ provenance, reasons: [...reasons[i]] }));
}

export function screen(dir: string, indexPin: string, contactsDir: string, contactsPin: string, out: string) {
	assert.equal(filePin(dir, "index.json"), indexPin, "index_drift");
	assert.equal(filePin(contactsDir, "development-contacts.json"), contactsPin, "contacts_drift");
	const { mode, records } = read<{
		mode: "history" | "fetch";
		records: { request: string; pin?: string; blocked?: string }[];
	}>(dir, "index.json");
	assert(mode === "history" || mode === "fetch");
	const material = records.flatMap(({ pin, request }, i) => {
		if (!pin) return [];
		const folder = join(dir, String(i));
		assert.equal(filePin(folder, "material.json"), pin, "material_drift");
		const row = read<Material>(folder, "material.json");
		if (mode === "fetch") assert.equal(row.url, request);
		return [row];
	});
	const screened = classify(material, read<Contacts>(contactsDir, "development-contacts.json"));
	const inputs: Input[] = [];
	const forms: {
		snapshot: string;
		provenance: ReturnType<typeof identify>["provenance"];
		inputSha256: string;
		privateReview: unknown;
	}[] = [];
	let cursor = 0;
	const audit = records.map(({ request, pin, blocked }) => {
		if (!pin) return { request, reasons: [blocked ?? "missing"] };
		const row = material[cursor];
		const { provenance, reasons } = screened[cursor++];
		const window = windowFor(row, row.pages, row.gap);
		if (mode === "history") reasons.push("development_cache");
		if (window.gap || window.target !== "present") reasons.push("release_gap");
		if (!reasons.length) {
			const { files, snapshot, manifest, gaps } = row.client;
			assert(!gaps.length && files.length && row.before.length && row.after.length, "input_gap");
			const input = {
				name: row.package,
				client: { snapshot, files: files.map(({ file, source }) => ({ file, source })), manifest, gaps },
				before: row.before,
				after: row.after,
				bodies: window.releases.map((r) => r.body ?? ""),
			};
			inputs.push(input);
			const template = read<{ privateReview: unknown }>(
				join(import.meta.dirname, "../../../docs/rsi-validation"),
				"case.template.json",
			);
			forms.push({ snapshot, provenance, inputSha256: hash(encode(input)), privateReview: template.privateReview });
		}
		return { request, pin, provenance, reasons };
	});
	mkdirSync(out, { mode: 0o700 });
	put(out, "screen.json", { mode, indexPin, contactsPin, audit });
	put(out, "inputs.json", inputs);
	const pin = seal(out);
	const review = join(out, "review");
	mkdirSync(review, { mode: 0o700 });
	put(review, `review-${pin}.json`, { pin, forms });
	return {
		requested: records.length,
		collected: material.length,
		pending: inputs.length,
		blocked: records.length - inputs.length,
		pin,
	};
}
