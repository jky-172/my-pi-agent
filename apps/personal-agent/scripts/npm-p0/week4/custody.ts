// Custodian-only adapter from the two pinned evidence stores to the existing single-owner ceremony.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { groupUpgrades } from "../week3/screen-groups.ts";
import { type Budget, type Input, limits, model } from "../week3-closeout/plan.ts";
import type { Answer, Evidence, Packet } from "../week3-closeout/review.ts";
import type { Candidate } from "../week3-closeout/screen.ts";
import {
	approval,
	type Context,
	deck,
	digest,
	message,
	preflight,
	prepare,
	seal,
	store,
	verifySeal,
} from "../week3-closeout/seal.ts";
import { batch, preview } from "./identity.ts";
import { windowFor } from "./releases.ts";

const app = join(import.meta.dirname, "../../..");
const template = "experiments/npm-p0/week-3-closeout/w3s-1/review.html";
type Source = {
	candidate: Candidate;
	preview: { caseId: string; facts: string; advice: string; sites: Answer["sites"]; suggestion: string };
	packages: string[];
	refs: string[];
	rounds: Evidence["rounds"];
	pages: string[];
	gap: string | null;
	archive: Parameters<typeof windowFor>[1];
};
type Mapping = { original: string; caseId: string };
type Review = { caseId: string; scope: string; basis: string; tests: number[]; language: "JS" | "TS" };
export type Grant = Budget & {
	quoteSource: string;
	quoteDigest: string;
	maxDiskBytes: number;
	maxMemoryBytes: number;
	maxParallel: number;
	authorized: boolean;
};

function bytes(dir: string, name: string) {
	const path = join(dir, name);
	assert(lstatSync(path).isFile(), "regular_file");
	return readFileSync(path);
}
function load<T>(dir: string, name: string): T {
	return JSON.parse(bytes(dir, name).toString("utf8"));
}
function blob(dir: string, key: string) {
	assert.match(key, /^[a-f0-9]{64}$/, "digest");
	const raw = bytes(dir, join("blobs", key));
	assert(raw.length && digest(raw) === key, "changed_blob");
	return raw;
}
function inventory() {
	const files = [
		"../../package-lock.json",
		"../../package.json",
		"package.json",
		"tsconfig.json",
		"../../docs/annotation-spec.md",
		"docs/npm-p0-plan.md",
		"experiments/npm-p0/week-3/protocol.md",
		"experiments/npm-p0/week-3-closeout/w3s-1/protocol.md",
		template,
	];
	for (const base of [
		"src",
		"scripts",
		"../../packages/agent/src",
		"../../packages/ai/src",
		"../../packages/durable/src",
		"../../packages/chord/src",
	]) {
		for (const file of readdirSync(join(app, base), { recursive: true, encoding: "utf8" })) {
			if (/\.(ts|py|mjs|txt|json)$/.test(file)) files.push(`${base}/${file.split(sep).join("/")}`);
		}
	}
	return Object.fromEntries(files.sort().map((f) => [f, digest(bytes(app, f))]));
}

function original(mode: string, dir: string) {
	const raw = execFileSync("python", ["-B", join(import.meta.dirname, "custodian.py"), mode, dir], {
		encoding: "utf8",
		maxBuffer: 128 * 1024 ** 2,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const result: (Source & { tags: Source["archive"] })[] = JSON.parse(raw);
	assert.equal(result.length, 24, "size");
	assert.equal(new Set(result.map((r) => r.candidate.repo.toLowerCase())).size, 24, "duplicates");
	return result.map(({ archive, tags, ...item }) => ({
		...item,
		window: windowFor(item.candidate, archive, item.gap, tags),
	}));
}
type Item = ReturnType<typeof original>[number];

function generate(dir: string, mode: string, items: Item[]) {
	const writing = mode === "stage";
	if (writing) {
		const map = items
			.map((i) => ({ original: i.candidate.id, caseId: randomUUID() }))
			.sort((a, b) => a.caseId.localeCompare(b.caseId));
		store(dir, "mapping.json", JSON.stringify(map));
	}
	const mapping = load<Mapping[]>(dir, "mapping.json");
	assert.equal(mapping.length, 24);
	assert.equal(new Set(mapping.map((m) => m.original)).size, 24);
	assert.equal(new Set(mapping.map((m) => m.caseId)).size, 24);
	const ordered = mapping.map(({ original, caseId }, i) => {
		assert.match(caseId, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);
		if (i) assert(caseId > mapping[i - 1].caseId, "order");
		const row = items.find((r) => r.candidate.id === original);
		assert(row);
		return { ...row, candidate: { ...row.candidate, id: caseId } };
	});
	const queue = ordered.map((r) => r.candidate);
	const groups = groupUpgrades(queue, { repositories: new Set(), packages: new Set() });
	const implementation = {
		...inventory(),
		preview,
		mapping: digest(bytes(dir, "mapping.json")),
		pages: digest(JSON.stringify(ordered.map((r) => r.pages))),
	};
	const ctx: Context = { kind: "solo", batch, queue, groups, implementation };
	function put(data: unknown) {
		const raw = JSON.stringify(data);
		const key = digest(raw);
		if (writing || mode === "prepare") storeIfNew(dir, key, raw);
		else blob(dir, key);
		return key;
	}
	if (writing) {
		store(
			dir,
			"review.json",
			JSON.stringify(
				ordered.map((r) => ({
					caseId: r.candidate.id,
					language: r.candidate.check === "tsconfig.json" ? "TS" : "JS",
					basis: "",
					scope: "",
					tests: r.rounds.map(() => null),
				})),
				null,
				2,
			),
		);
		store(
			dir,
			"budget.template.json",
			JSON.stringify(
				{
					batch,
					model,
					authorized: false,
					quoteSource: "",
					quoteDigest: "",
					quotedAt: "",
					expires: "",
					maxInputTokens: null,
					inputMicroPerMillion: null,
					outputMicroPerMillion: null,
					capMicroCny: null,
					maxDiskBytes: null,
					maxMemoryBytes: null,
					maxParallel: null,
				},
				null,
				2,
			),
		);
	}
	const notes = load<Review[]>(dir, "review.json");
	assert.deepEqual(
		notes.map((n) => n.caseId),
		queue.map((c) => c.id),
		"notes",
	);
	const settings = ordered.map((r, i) => {
		const language = notes[i].language;
		assert(language === "JS" || language === "TS", "language");
		const commands = put({
			install: ["npm", "ci", "--offline", "--ignore-scripts", "--no-audit", "--no-fund"],
			check: language === "TS" ? ["tsc", "--noEmit", "--pretty", "false"] : ["load"],
			limits,
		});
		return {
			caseId: r.candidate.id,
			oldPackage: r.packages[0],
			newPackage: r.packages[1],
			commands,
			environment: put({ node: "18.20.8", npm: "10.8.2", isolation: "wsl2-bwrap-offline", uid: 65534 }),
			releases: put(r.window),
		};
	});
	if (writing) {
		// Give the owner the observations and original references before showing suggestions or site hints.
		store(
			dir,
			"observations.json",
			JSON.stringify(
				ordered.map((r, i) => ({
					caseId: r.candidate.id,
					package: r.candidate.package,
					from: r.candidate.from,
					to: r.candidate.to,
					facts: r.preview.facts,
					artifacts: r.refs,
					rounds: r.rounds,
					source: r.candidate.sourceDigest,
					oldLock: r.candidate.oldLock,
					targetLock: r.candidate.targetLock,
					releases: settings[i].releases,
				})),
				null,
				2,
			),
		);
		return;
	}
	const preparing = mode === "prepare";
	for (const [i, n] of notes.entries()) {
		assert(n.basis.trim() && n.scope.trim() && n.tests.length === ordered[i].rounds.length, "owner_evidence_review");
		assert(
			n.tests.every((v) => Number.isSafeInteger(v) && v >= 0),
			"tests",
		);
	}
	if (preparing) store(dir, "settings.json", JSON.stringify(settings));
	else assert.deepEqual(load(dir, "settings.json"), settings, "changed_settings");
	if (preparing) prepare(ctx, dir);
	const inputs: Input[] = bytes(dir, "inputs.jsonl")
		.toString()
		.trimEnd()
		.split(/\r?\n/)
		.map((l) => JSON.parse(l));
	const proofs = ordered.map((r, i) => {
		const { caseId, basis, scope, tests } = notes[i];
		const full = r.rounds.length === 4;
		const record: Evidence = {
			caseId,
			input: digest(JSON.stringify(inputs[i])),
			kind: full ? "independent_check" : "human_audit",
			basis,
			scope,
			artifacts: [...r.refs, r.candidate.oldLock, r.candidate.targetLock],
			rounds: full ? r.rounds.map((v, j) => ({ ...v, tests: tests[j] })) : [],
		};
		const raw = JSON.stringify(record);
		const evidence = digest(raw);
		if (preparing) storeIfNew(dir, evidence, raw);
		return { caseId, evidence, publicLog: null };
	});
	if (preparing) {
		store(dir, "proofs.json", JSON.stringify(proofs));
		deck(ctx, dir);
		const packets = load<Packet[]>(dir, "packets.json");
		const items = ordered.map(({ preview: p }, i) => ({
			...p,
			...packets[i],
			facts: `请根据摘要核对原件。以下为取证摘录。\n${p.facts}`,
		}));
		const html = bytes(app, template).toString().replaceAll("'w3s-1'", `'${batch}'`);
		const marker = 'id="local" type="application/json">null</script>';
		assert(html.includes(marker));
		const body = JSON.stringify({ batch, mode: "formal", items }).replaceAll("<", "\\u003c");
		store(
			dir,
			"owner.html",
			html.replace(marker, () => marker.replace("null", () => body)),
		);
		return;
	}
	assert.deepEqual(load(dir, "proofs.json"), proofs, "evidence");
	assert.deepEqual(
		inputs.map(({ caseId, environment, commands, oldPackage, newPackage, releases }) => ({
			caseId,
			oldPackage,
			newPackage,
			commands,
			environment,
			releases,
		})),
		settings,
		"input_drift",
	);
	const labels: Answer[] = bytes(dir, "labels.jsonl")
		.toString()
		.trimEnd()
		.split(/\r?\n/)
		.map((l) => JSON.parse(l));
	for (const a of labels) {
		const row = ordered.find((r) => r.candidate.id === a.caseId);
		assert(row);
		if (row.preview.suggestion !== a.outcome) assert.equal(a.dispute, "resolved", "unresolved_difference");
	}
	ctx.implementation.review = digest(bytes(dir, "review.json"));
	ctx.implementation.settings = digest(bytes(dir, "settings.json"));
	return ctx;
}
function storeIfNew(dir: string, key: string, raw: string) {
	const folder = join(dir, "blobs");
	try {
		store(folder, key, raw);
	} catch {
		blob(dir, key);
	}
}

function attest(dir: string, ctx: Context) {
	const budget = load<Grant>(dir, "budget.json");
	assert(budget.authorized === true && /^https:\/\//.test(budget.quoteSource), "quote");
	blob(dir, budget.quoteDigest);
	for (const n of [budget.maxDiskBytes, budget.maxMemoryBytes, budget.maxParallel])
		assert(Number.isSafeInteger(n) && n > 0, "resources");
	const custody = load<{ isolationRecord: string }>(dir, "custody.json");
	const record = JSON.parse(blob(dir, custody.isolationRecord).toString());
	assert(
		record.batch === batch &&
			record.mode === "restricted_account" &&
			record.inputs === digest(bytes(dir, "inputs.jsonl")) &&
			record.plan === digest(bytes(dir, "plan.json")),
		"isolation",
	);
	assert.equal(record.implementation, digest(JSON.stringify(ctx.implementation)), "runner_drift");
	assert(record.account.trim() && record.account !== record.custodian && record.custodian.trim(), "account");
	assert.deepEqual(
		record.probes,
		["A", "B", "C", "R", "D", "E"].map((group) => ({
			group,
			allowed: true,
			denied: [
				"custody",
				"labels",
				"preview",
				"report",
				"independent",
				"future-log",
				...(["D", "E"].includes(group) ? [] : ["public-log"]),
			],
		})),
		"isolation_probe",
	);
	blob(dir, record.transcript);
}
export function external(path: string) {
	const dir = realpathSync(path);
	const rel = relative(realpathSync(join(app, "../..")), dir);
	assert(isAbsolute(rel) || rel.startsWith(`..${sep}`), "external_storage");
	return dir;
}
export function verified(dir: string, pin: string, root: string) {
	assert.equal(dir, external(dir));
	const ctx = generate(dir, "verify", original("verify", dir));
	assert(ctx);
	attest(dir, ctx);
	verifySeal(ctx, dir, pin, root);
	return ctx;
}
function main() {
	const [mode, path, pin, root, ...extra] = process.argv.slice(2);
	assert(!extra.length);
	if (mode === "status" || (!path && mode === "preflight")) {
		const items = original("inspect", realpathSync(tmpdir()));
		console.log({
			batch,
			preview,
			cases: items.length,
			libraries: new Set(items.map((r) => r.candidate.upstream.toLowerCase())).size,
			windows: Object.fromEntries(
				["present", "missing", "unknown"].map((k) => [k, items.filter((r) => r.window.target === k).length]),
			),
			pageGaps: items.filter((r) => r.gap).length,
			verifiedOwner: 0,
			formal: false,
			implementation: digest(JSON.stringify(inventory())),
		});
		if (mode === "preflight") process.exitCode = 1;
		return;
	}
	const dir = external(path);
	if (mode === "verify" || mode === "ready") {
		assert(root && pin, "external_pins");
		const ctx = verified(dir, pin, root);
		if (mode === "ready") preflight(ctx, dir, pin, Date.now());
		console.log({ batch, verified: true, liveAuthorizationChecked: mode === "ready" });
		return;
	}
	assert(["stage", "prepare", "binding", "request", "preflight", "seal"].includes(mode) && !root, "mode");
	const ctx = generate(dir, mode, original(mode === "stage" ? "stage" : "verify", dir));
	if (!ctx) return;
	if (mode === "binding") {
		console.log({
			batch,
			implementation: digest(JSON.stringify(ctx.implementation)),
			inputs: digest(bytes(dir, "inputs.jsonl")),
			plan: digest(bytes(dir, "plan.json")),
		});
		return;
	}
	assert(pin, "trust_pin");
	attest(dir, ctx);
	if (mode === "seal") console.log({ batch, root: seal(ctx, dir, pin) });
	else {
		const { statement } =
			mode === "request" ? approval(ctx, dir, pin, Date.now()) : preflight(ctx, dir, pin, Date.now());
		if (mode === "request") store(dir, "owner.txt", message("owner", statement).toString());
		console.log({
			batch,
			totals: statement.totals,
			libraries: statement.libraries,
			reserved: statement.reserved,
			perCase: statement.reserved / 24,
			cap: statement.budget.capMicroCny,
		});
	}
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		const reason = error instanceof Error ? error.message.split("\n")[0] : "";
		console.error(/^[a-z_]+$/.test(reason) ? reason : "invalid_or_missing_material");
		process.exitCode = 1;
	}
}
