// Reconnect the supplementary projects to the original development and exposure graph.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import semver from "semver";
import { type Coordinate, groupUpgrades } from "../week3/screen-groups.ts";
import { roster } from "../week3-closeout/roster.ts";
import { firstRound } from "../week3-closeout/screen.ts";

const app = join(import.meta.dirname, "../../..");
const dir = join(app, ".artifacts/npm-p0/w3s-2");
const experiments = join(app, "experiments");
type Release = { repository: string; packageName: string };
type Identity = { name: string; id?: number; current?: string; root?: string; parent?: string; template?: string };
type Meta = { version: string; license: string; repository: string; integrity: string; name: string };
type Side = {
	spec: string;
	version: string;
	direct: string;
	integrity: string;
	checkDigest: string;
	licenses: Record<string, [string, string]>;
	declared?: string;
	engines?: { node?: string };
	origin: string | { url?: string } | null;
};
type Row = Coordinate & { source: string; metadata: { before: Side; after: Side; registry: Meta[] } };

function read<T>(name: string): T {
	return JSON.parse(readFileSync(name, "utf8"));
}

function repo(url: string) {
	return /(?:github\.com[/:]|^github:|^)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1].toLowerCase();
}

function history() {
	const previous = read<{ exposure: { repositories: string[] }; development: Coordinate[]; candidates: Coordinate[] }>(
		join(experiments, "npm-p0/week-3/screen/handoff-v2.json"),
	);
	const flash = read<{ repositories: string[]; packages: string[] }>(join(experiments, "flash-200/history.json"));
	const repositories = new Set([...previous.exposure.repositories, ...flash.repositories].map((n) => n.toLowerCase()));
	const packages = new Set(flash.packages.map((n) => n.toLowerCase()));
	for (const item of [
		...read<{ screening: Release[] }>(join(experiments, "flash-200/screening.json")).screening,
		...read<{ rows: Release[] }>(join(experiments, "flash-c8-200/screening.json")).rows,
	]) {
		repositories.add(item.repository.toLowerCase());
		packages.add(item.packageName.toLowerCase());
	}
	for (const row of firstRound().history.later) {
		if (row.repo) repositories.add(row.repo.toLowerCase());
		packages.add(row.name.toLowerCase());
	}
	const titles = read<{ titles: Record<string, string[][]> }>(join(experiments, "npm-p0/week-3/search.json"));
	const migrations = Object.values(titles.titles)
		.flat()
		.map(([, title]) => /\bbump ([\w.-]+) from (\d+\.\d+\.\d+) to (\d+\.\d+\.\d+)\b/i.exec(title));
	const prior = roster().queue;
	const legacy = previous.candidates
		.filter((c) => !prior.some((r) => r.id === c.id))
		.map((c) => ({ ...c, exposure: "development" as const }));
	return { repositories, packages, migrations, prior, baseline: [...previous.development, ...legacy, ...prior] };
}

function admit(ids: string[]) {
	const { repositories, packages, migrations, prior, baseline } = history();
	const identities = readdirSync(join(dir, "origins")).flatMap((f) => read<Identity[]>(join(dir, "origins", f)));
	const redirects = read<Record<string, number>>(join(dir, "redirect.json"));
	const resolve = (name: string) => {
		const target = identities.find((r) => r.id && (r.name.toLowerCase() === name || r.id === redirects[name]));
		assert(target?.current, `identity ${name}`);
		return target;
	};
	const rows = readdirSync(join(dir, "audit"))
		.flatMap((f) =>
			readFileSync(join(dir, "audit", f), "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((line): Row => JSON.parse(line)),
		)
		.filter((r) => ids.includes(r.id) && r.metadata)
		.sort((a, b) => a.id.localeCompare(b.id));
	assert.deepEqual(
		rows.map((r) => r.id),
		ids,
	);
	const searchIds = new Set<string>();
	const seen = new Set(prior.map((c) => c.repo.toLowerCase()));
	const additions = rows.map((r) => {
		const { before, after, registry } = r.metadata;
		const upstream = repo(registry[0].repository);
		assert(upstream && upstream === repo(registry[1].repository));
		assert(before.checkDigest && before.checkDigest === after.checkDigest && before.direct === after.direct);
		const license = Object.values(before.licenses)[0]?.[0];
		assert(license && (!before.declared || license === before.declared));
		assert(!before.engines?.node || semver.satisfies("18.20.8", before.engines.node), r.id);
		for (const [side, version, npm] of [
			[before, r.from, registry[0]],
			[after, r.to, registry[1]],
		] as const) {
			assert(npm.license && npm.license !== "UNLICENSED" && npm.name === r.package);
			assert(side.version === version && npm.version === version && semver.satisfies(version, side.spec));
			assert(side.integrity && side.integrity === npm.integrity);
		}
		const origin = repo(typeof before.origin === "string" ? before.origin : (before.origin?.url ?? ""));
		const names = new Set([r.repo.toLowerCase(), upstream]);
		if (repositories.has(upstream) || repositories.has(r.repo.toLowerCase())) searchIds.add(r.id);
		if (origin) names.add(origin);
		const client = resolve(r.repo.toLowerCase());
		const root = (client.root ?? origin ?? client.current)?.toLowerCase();
		assert(root && !seen.has(root), `duplicate origin ${r.id}`);
		seen.add(root);
		for (const name of names) {
			const info = resolve(name);
			for (const alias of [info.root, info.current, info.parent, info.template]) {
				if (
					alias &&
					(repositories.has(alias.toLowerCase()) ||
						baseline.some(
							(c) =>
								c.repo.toLowerCase() === alias.toLowerCase() ||
								c.upstream.toLowerCase() === alias.toLowerCase(),
						))
				)
					searchIds.add(r.id);
			}
		}
		if (migrations.some((m) => m && m[1].toLowerCase() === r.package && m[2] === r.from && m[3] === r.to))
			searchIds.add(r.id);
		return {
			id: r.id,
			repo: root,
			upstream: (resolve(upstream).current ?? upstream).toLowerCase(),
			package: r.package,
			from: r.from,
			to: r.to,
			exposure: "metadata" as const,
		};
	});
	const groups = groupUpgrades([...baseline, ...additions], { repositories, packages, searchIds });
	return additions.map((r) => ({ ...r, ...groups.find((g) => g.id === r.id) }));
}

if (import.meta.main) console.log(JSON.stringify(admit(process.argv.slice(2))));
