// Independent fixtures. The faux service is scripted by input variant and never receives labels.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCandidate, verifyCandidate } from "../../../src/agent/verification.ts";
import { rank, scanClient } from "../../../src/analysis/call-index.ts";
import { compareApi } from "../../../src/analysis/package-api.ts";
import { digest } from "../week3/cases.ts";
import { direct } from "../week3/diagnostics.ts";
import type { Group, Label, Prediction, Site } from "../week3/score.ts";
import { model } from "../week3-closeout/plan.ts";
import { digest as hash, store } from "../week3-closeout/seal.ts";
import {
	binding,
	type Cell,
	type Execution,
	type Frozen,
	query,
	reopen,
	type Static,
	sealPredictions,
	site,
	staticSeal,
	type Task,
} from "./archive.ts";
import { rehearsal } from "./identity.ts";
import { type Attempt, reserveAttempt, totals } from "./ledger.ts";
import { evaluate } from "./metrics.ts";

const epoch = Date.parse("2026-01-01T00:00:00Z");
const release = "Review gamma before upgrading.";
const pkg = (code: string) =>
	new Map([
		["package.json", '{"type":"module"}'],
		["index.js", code],
	]);
const before = pkg("export function alpha(){} export function beta(){} export function gamma(){}");
const after = pkg(`${before.get("index.js")}\nexport function extra(){}`);

function fixture(i: number) {
	const name = `fixture-${i % 8}`;
	const file = i % 2 ? "client.ts" : "client.js";
	const text = `import {alpha,beta,gamma} from '${name}';\nalpha();\nbeta();\ngamma();\n`;
	return { name, file, text };
}
export function frozen(): Frozen {
	const tasks = Array.from({ length: 24 }, (_, i): Task => {
		const { name, text, file } = fixture(i);
		const source = digest({ file, text });
		return {
			caseId: digest(["synthetic", i]).slice(0, 16),
			upstream: `demo/${name}`,
			language: i % 2 ? "TS" : "JS",
			tsNamed: !!(i % 2),
			from: "1.0.0",
			to: "2.0.0",
			source,
			sha: source.slice(0, 40),
			input: digest([i, source]),
			packages: digest([[...before], [...after]]),
			releases: digest(release),
		};
	});
	const budget = {
		batch: rehearsal,
		model,
		quotedAt: new Date(epoch).toISOString(),
		expires: new Date(epoch + 3600000).toISOString(),
		maxInputTokens: 1024,
		inputMicroPerMillion: 1000000,
		outputMicroPerMillion: 2000000,
		capMicroCny: 500000,
	};
	return { batch: rehearsal, root: digest([tasks, budget]), tasks, budget };
}
function faux(
	f: Frozen,
	t: Task,
	entries: Attempt[],
	stage: Attempt["stage"],
	input: string,
	reply: unknown,
	tools = 0,
) {
	const { pending } = reserveAttempt(
		entries,
		f.budget,
		f.batch,
		t.caseId,
		stage,
		input,
		tools,
		epoch + entries.length * 1000,
	);
	const raw = JSON.stringify(reply);
	const entry = { ...pending, receipt: { raw, input: 100 + entries.length, output: 50, ms: 10 } };
	entries.push(entry);
	return raw;
}
function base(caseId: string, group: Group, sites: Site[], ms: number, microCny: number | null): Prediction {
	return {
		caseId,
		group,
		sites,
		decision: "unknown",
		status: "completed",
		reason: "abstain",
		ms,
		microCny,
		claims: [],
	};
}
export function simulateStatic(f: Frozen, t: Task, i: number): Static {
	assert.equal(f.batch, rehearsal);
	const { name, file, text } = fixture(i);
	const scan = scanClient(name, {
		files: [{ file, source: text }],
		gaps: [],
		manifest: '{"type":"module"}',
		snapshot: t.source,
	});
	const api = compareApi(name, name, "import", before, after);
	const pool = rank(scan, [api]).ranked;
	const attempts: Attempt[] = [];
	const proposal = faux(f, t, attempts, "proposal", t.releases, { reviewed: ["r1"], changes: [], locations: [] });
	const candidate = parseCandidate(proposal);
	assert(candidate.kind === "ok");
	const checked = verifyCandidate(
		candidate.value,
		{
			packageName: name,
			installedVersion: t.from,
			targetVersion: t.to,
			repository: t.upstream,
			queries: [],
			releases: [
				{
					ref: "r1",
					version: t.to,
					snapshotRef: t.releases,
					release: {
						releaseId: 1,
						tagName: t.to,
						rawBody: release,
						repository: t.upstream,
						releaseUrl: `https://github.com/${t.upstream}/releases/tag/${t.to}`,
						publishedAt: new Date(epoch).toISOString(),
						collectedAt: new Date(epoch).toISOString(),
					},
				},
			],
		},
		"clauses-9",
	);
	const named = t.tsNamed ? pool.filter((p) => p.kind === "import") : [];
	const e = {
		caseId: t.caseId,
		sha: t.sha,
		from: t.from,
		to: t.to,
		source: t.source,
		packages: t.packages,
		releases: t.releases,
		named: digest(named),
		pool: digest(pool),
		proposal: digest(proposal),
	};
	const row = (g: Group, sites: Site[], ms: number, fee: number | null): Cell => ({
		...base(t.caseId, g, sites, ms, fee),
		...binding(f, t, e, g),
	});
	const cost = () => totals(attempts, f.budget, f.batch);
	const a = row("A", [], cost().ms, cost().estimated);
	assert.equal(checked.usage.imports.length, 0);
	if (!named.length) {
		a.status = "unsupported";
		a.reason = "no_ts_named_import";
	}
	const words = new Set(release.match(/[a-zA-Z_$][\w$]*/g));
	const tier = (p: (typeof pool)[number]) => (p.risk ? 0 : words.has(p.members[0] ?? p.exportName) ? 1 : 2);
	const b = row("B", pool.map(site), 2, 0);
	const r = row("R", pool.toSorted((x, y) => tier(x) - tier(y)).map(site), 3, 0);
	const calls = pool.filter((p) => p.kind === "call");
	const initial = [pool[0], calls[0], calls[1]];
	const ids = (items: typeof pool) => items.map((p) => p.id);
	const ref = binding(f, t, e, "C").inputDigest;
	faux(f, t, attempts, "first", ref, { ids: ids(initial), find_call_usage: [calls[2].id] });
	const first = base(t.caseId, "C", initial.map(site), cost().ms, cost().estimated);
	const lookups = [query(pool, calls[2].id, t.source)];
	const selection = i % 3 === 0 ? [calls[2], calls[1], pool[0]] : initial;
	const fail = i === 7;
	faux(f, t, attempts, "lookup", digest([ref, lookups]), fail ? { ids: ["unknown"] } : { ids: ids(selection) }, 1);
	const c = row("C", fail ? [] : selection.map(site), cost().ms, cost().estimated);
	if (fail) {
		c.reason = "invalid_candidate";
		c.status = "failed";
	}
	return { evidence: e, pool, first, lookups, attempts, cells: [a, b, r, c] };
}

export function simulatePublic(f: Frozen, t: Task, i: number, s: Static): Execution {
	assert.equal(f.batch, rehearsal);
	const { file, text } = fixture(i);
	const sources = { [file]: text };
	const logs = ["A1", "B1", "A2", "B2"].map((label, n) => {
		const broken = (i < 10 && n % 2 === 1) || i === 20;
		const message =
			t.language === "JS"
				? `file:///case/${file}:1\nimport\n^\nSyntaxError: unavailable`
				: `${file}(1,1): error TS2305: unavailable`;
		return {
			label,
			exit: broken ? 1 : 0,
			text: broken ? message : "",
			entry: "/case/node_modules/demo/index.js",
			error: i >= 21 ? "install_failed" : null,
			version: n % 2 ? t.to : t.from,
		};
	});
	const log = digest(logs);
	const e = { ...s.evidence, log };
	const d = direct(logs, sources);
	const directCell: Cell = {
		...base(t.caseId, "D", d.sites, 40, 0),
		...binding(f, t, e, "D"),
		decision: d.decision,
		reason: d.reason,
	};
	const c = s.cells.find((p) => p.group === "C");
	assert(c);
	const all = s.attempts.slice();
	const output: Cell = { ...base(t.caseId, "E", [], c.ms ?? 0, c.microCny), ...binding(f, t, e, "E") };
	if (c.status !== "completed") {
		output.status = "not_run";
		output.reason = "missing_C";
	} else {
		const diagnostics = i === 0 ? [] : d.sites;
		const ids: string[] = JSON.parse(s.attempts.at(-1)?.receipt?.raw ?? "{}").ids;
		const decision = diagnostics.length
			? "regression"
			: logs.every((l) => !l.exit && !l.error)
				? "passed"
				: "unknown";
		const reason = decision === "unknown" ? `gap:${d.reason}` : "public_check";
		faux(f, t, all, "explain", output.inputDigest, {
			caseId: t.caseId,
			from: t.from,
			to: t.to,
			ids,
			log,
			decision,
			diagnostics,
			signature: d.signatures[0] ?? null,
			reason,
		});
		const cost = totals(all, f.budget, f.batch);
		output.decision = decision;
		output.reason = reason;
		output.ms = cost.ms;
		output.microCny = cost.estimated;
		output.sites = [...diagnostics, ...c.sites];
		if (decision !== "unknown")
			output.claims = [{ from: t.from, to: t.to, site: output.sites[0], decision, check: log, scope: "tested" }];
	}
	return {
		logs,
		sources,
		attempts: all.slice(s.attempts.length),
		cells: [directCell, output],
		roundMs: [10, 10, 10, 10],
	};
}

// Hand-written coordinates, never derived from the scanner or the public logs.
function answers(tasks: Task[]): Label[] {
	return tasks.map((t, i) => {
		const { name, file } = fixture(i);
		const call: Site = {
			file,
			entry: name,
			kind: "call",
			line: i % 2 ? 2 : 4,
			column: 1,
			members: [],
			exportName: i % 2 ? "alpha" : "gamma",
		};
		const diagnostic: Site = { file, entry: "", kind: "diagnostic", line: 1, column: 1, members: [], exportName: "" };
		return {
			caseId: t.caseId,
			sites: i < 10 ? [call, diagnostic] : [call],
			complete: i < 10 ? ["call", "diagnostic"] : ["diagnostic"],
			review: "pending",
			independent: i !== 19,
			outcome: i < 10 ? "regression" : i < 20 ? "passed" : "insufficient",
			evidence: [],
		};
	});
}

export function run(dir: string, mode: "write" | "read", pin?: string) {
	const f = frozen();
	if (mode === "write") mkdirSync(dir, { recursive: true });
	const publish = (name: string, value: unknown) => {
		const raw = `${JSON.stringify(value, null, 2)}\n`;
		if (mode === "write" && !existsSync(join(dir, name))) store(dir, name, raw);
		const key = hash(readFileSync(join(dir, name)));
		assert.equal(key, hash(raw), "artifact_drift");
		return key;
	};
	if (mode === "read") assert.equal(hash(readFileSync(join(dir, "checksums.json"))), pin, "external_pin");
	const plan = publish("plan.json", f);
	const rows = f.tasks.map((t, i) => simulateStatic(f, t, i));
	const anchor = staticSeal(f, dir, rows, existsSync(join(dir, "static-seal.json")) ? "read" : mode);
	const { root } = sealPredictions(
		f,
		dir,
		rows,
		anchor,
		() => f.tasks.map((t, i) => simulatePublic(f, t, i, rows[i])),
		mode,
	);
	const trials = reopen(f, dir, anchor, root);
	const predictions = trials.flatMap((r) => [...r.static.cells, ...r.execution.cells]);
	const metrics = evaluate(
		f.tasks,
		predictions,
		answers(f.tasks),
		rows.map((s) => s.first),
		rows.map((s) => s.lookups.length),
	);
	const summary = publish("results.json", {
		origin: rehearsal,
		groups: metrics.groups,
		language: metrics.language,
		upstream: metrics.upstream,
		execution: metrics.execution,
		targets: metrics.targets,
	});
	const pairs = publish("pairs.json", metrics.pairs);
	const changes = publish(
		"ranking.json",
		trials.map(({ task, static: s }, i) => ({
			caseId: task.caseId,
			pool: s.evidence.pool,
			top: s.cells
				.filter((c) => c.group !== "A")
				.map((c) => ({ group: c.group, lines: [...new Set(c.sites.map((v) => v.line))].slice(0, 3) })),
			lookup: metrics.tools.rows[i],
			first: metrics.ranking[i].first,
		})),
	);
	const costs = publish("costs.json", {
		source: "simulated",
		paid: 0,
		realRequests: 0,
		rows: trials.map((t) => totals([...t.static.attempts, ...t.execution.attempts], f.budget, f.batch)),
		totals: metrics.cost.total,
	});
	const manifest = publish("checksums.json", { batch: rehearsal, plan, anchor, root, summary, pairs, changes, costs });
	return {
		batch: rehearsal,
		manifest,
		static: 72,
		rules: 24,
		public: 48,
		realRequests: 0,
		paid: 0,
		pairs: metrics.pairs.map((p) => ({
			pair: p.pair,
			wins: p.planned.wins,
			losses: p.planned.losses,
			ties: p.planned.ties,
		})),
	};
}
if (import.meta.main) {
	const [mode, dir, pin] = process.argv.slice(2);
	assert(mode === "write" || mode === "read");
	console.log(run(dir, mode, pin));
}
