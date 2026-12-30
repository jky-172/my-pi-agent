// Recompute the isolated setup-python trial and connect the original assertion to both package versions.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { distinctSites } from "../../src/analysis/call-index.ts";
import { load, save } from "../../src/analysis/store.ts";
import { safeRead } from "../../src/tools/project.ts";
import { authorize } from "./ab-plan.ts";
import { verifyTask } from "./ab-replay.ts";
import type { Receipt } from "./ab-session.ts";
import { verifyLedger } from "./close-replay.ts";
import { type Action, deliver, locations } from "./project-report.ts";
import { type Grant, hash } from "./projects.ts";
import { pythonChecks } from "./python-checks.ts";
import { folder, pythonPlan } from "./python-plan.ts";
import { pythonTypes } from "./python-types.ts";
import { versions } from "./static.ts";

type Client = ReturnType<typeof pythonPlan>;
const id = "proof-setup-python";

function packageEvidence(p: Client, command: Action) {
	const { before, after } = p.upstream;
	const { types, files, companion } = pythonTypes(p, before.files, after.files);
	const { api, input } = p.prediction;
	assert(api);
	const key = {
		packageName: p.plan.package,
		before: before.ref.sha256,
		after: after.ref.sha256,
		analyzer: versions.packages,
		typescript: types.typescript,
		conditions: api.entries.map((e) => ({
			entry: e.entry,
			mode: e.mode,
			before: e.before.route,
			after: e.after.route,
		})),
		checker: types.version,
		config: types.configSha256,
		library: types.standardLibrarySha256,
		companion: companion.sha256,
		declarations: types.declarationCacheSha256,
		client: input,
	};
	const bindings = [before, after].map(({ files, ref }) => {
		const lines = [
			["index.js", 36, "const validRange = require('./ranges/valid')"],
			["index.js", 74, "validRange,"],
			["ranges/valid.js", 1, "const Range = require('../classes/range')"],
			["ranges/valid.js", 6, "return new Range(range, options).range || '*'"],
			["ranges/valid.js", 11, "module.exports = validRange"],
		] as const;
		return {
			version: ref.version,
			lines: lines.map(([file, line, text]) => {
				const source = files.get(file);
				assert(source && source.split(/\r?\n/)[line - 1]?.trim() === text, "package_binding");
				return { file, line, text, sha256: hash(source) };
			}),
		};
	});
	const data = { version: "package-evidence-1", key, ...api, companion, types, bindings };
	const text = `${JSON.stringify(data, null, 2)}\n`;
	const ref = hash(text);
	if (command !== "replay" && !existsSync(join(folder, "checksums.json"))) save(folder, text);
	assert.equal(hash(load(folder, ref)), ref);
	return { ref, key, types, files, changes: api.entries.flatMap((e) => e.changes) };
}

function trial(p: Client, allowed: Grant[]) {
	const { task } = p.prediction;
	const plan = `${task}-plan.json`,
		audit = `${task}-audit.json`;
	assert.deepEqual(JSON.parse(safeRead(folder, plan)), p.prediction, "prediction_drift");
	// Anchor the original settlement (including all four log digests) independently of the rendered report.
	const digest = hash(safeRead(folder, `${task}.json`));
	assert.equal(digest, "f594258e8707b652e55e805ba1168d358afbdf1e799fa810b30916b3b0cd3060", "settlement_changed");
	const ledger = safeRead(folder, audit);
	assert.equal(hash(ledger), "d4552b07121fa433ab747426e834f9c83309c9988d52a5236ad294093c2d6051", "audit_changed");
	const item = verifyTask(folder, p, allowed);
	const receipts: Receipt[] = item.trace.map((row) => JSON.parse(safeRead(folder, row.receipt)));
	verifyLedger(p, receipts, JSON.parse(ledger));
	const checks = pythonChecks(p, receipts);
	const typecheckMs = receipts
		.flatMap((r) => r.rows)
		.filter((r) => r.phase === "typecheck")
		.reduce((sum, r) => sum + r.elapsedMs, 0);
	const cost = { ...item.cost, typecheckMs };
	return { digest, checks, cost, trace: item.trace, files: [...item.files, plan, audit] };
}

export function pythonProof(allowed: Grant[], command: Action, projectId?: string, policy?: string) {
	const { grant } = authorize("close-setup-python", allowed);
	assert(
		command === "analyze" ? projectId === grant.projectId && policy === "static" : !projectId && !policy,
		"request_conflict",
	);
	if (command === "resume") assert(existsSync(join(folder, "close-setup-python-plan.json")), "unknown_run");
	const p = pythonPlan(allowed);
	const { task, from, to, input, delta } = p.prediction;
	const { release } = p.upstream;
	const sites = locations(p);
	const top = distinctSites(sites.all).slice(0, 3);
	const pkg = packageEvidence(p, command);
	const { digest, checks, cost, trace, files } = trial(p, allowed);
	const { execution, runs, selection, typecheck } = checks;
	const { A, B } = p.plan.sides;
	const origin = {
		repository: grant.repo,
		pr: 1042,
		root: ".",
		commits: [A, B].map((s) => ({
			sha: s.sha,
			tree: s.archive,
			manifest: s.files["package.json"],
			lock: s.files["package-lock.json"],
		})),
		delta,
		excludedBundles: ["dist/cache-save/index.js", "dist/setup/index.js"],
		omittedLinks: ["__tests__/data/inner/poetry.lock", "__tests__/data/inner/pyproject.toml"],
	};
	const parent = { task, digest, input };
	const review = { choice: { kind: "static", sites: top }, receipt: null };
	const diff = { ref: pkg.ref, key: pkg.key, types: pkg.types.status, gaps: pkg.types.gaps, changes: pkg.changes };
	const evidence = {
		version: "project-evidence-1",
		id,
		grant,
		from,
		to,
		parent,
		origin,
		release,
		online: null,
		diff,
		sites,
		review,
		execution: { ...checks, from, to },
		executionCost: cost,
	};
	const events = [
		{ kind: "input", id, grant, parent, origin },
		{ kind: "release", source: release.source, refs: release.refs },
		{ kind: "packages", ref: pkg.ref },
		{ kind: "locations", scanned: sites.scanned, sites: sites.all.length },
		{ kind: "ranking", mode: "static", receipt: null },
		...trace.map((row) => ({ kind: "archived_check", ...row })),
		{ kind: "result", id, static: sites.status, execution, typecheck },
	];
	const link = (version: string, line: number, term: string) => {
		const note = release.refs.find((r) => r.version === version);
		assert(
			note && release.lines.some((l) => l.ref === note.snapshotRef && l.line === line && l.text.includes(term)),
			"release_citation",
		);
		return `[${version} 第 ${line} 行](../../${release.source.directory}/snapshots/${note.snapshotRef}.json)（[原文](${note.releaseUrl})）`;
	};
	const checked = pkg.types.comparison;
	const source = `https://github.com/${grant.repo}/blob/${A.sha}`;
	const calls = sites.all.filter((s) => s.kind === "call" && s.group === "production").length;
	// This delivery describes a specific sealed observation. Never render a success narrative on incomplete evidence.
	assert(
		execution.kind === "not_reproduced" &&
			runs.every((r) => r.state === "pass" && r.typecheck?.exit === 0 && r.branchHits),
		"incomplete_trial",
	);
	assert(typecheck.baseline?.length === 0 && typecheck.addedDiagnostics?.length === 0 && checked, "compiler_evidence");
	const body = [
		`# ${grant.repo} · ${grant.packageName} ${from} → ${to}`,
		"",
		"**已测范围未复现回归**（`not_reproduced`）。两版各在干净副本运行两次。每轮 10 项版本校验断言通过，9 项求值到 `semver.validRange`，1 项 `nightly` 提前返回。四轮项目类型检查均通过。",
		"",
		`[Dependabot #1042](https://github.com/${grant.repo}/pull/1042) 的首个提交 [B](https://github.com/${grant.repo}/commit/${B.sha}) 与其父提交 [A](https://github.com/${grant.repo}/commit/${A.sha}) 只差清单和锁文件。根依赖 semver 升级，同时移除其嵌套的 lru-cache 与 yallist。[冻结输入](inputs/setup-python.json)含两棵 Git 树、原始清单、锁、客户端源码和测试。排除生成的 dist 包及两个符号链接测试夹具。`,
		"",
		"## 为什么检查这一行",
		"",
		`1. ${link("7.6.3", 5, "optimize Range parsing")}提到 Range 解析和格式化优化。${link("7.6.1", 11, "uninstall")}记录移除 lru-cache。按本项目区间从已归档的 ${release.coverage.records} 条 GitHub Release 中筛出 ${release.refs.length} 条，npm 版本历史仍为 unverified。`,
		`2. 两版 npm 包 SHA-512 与各自锁文件一致。[包差异与声明](snapshots/${pkg.ref}.json)可查 CommonJS 入口 index.js 第 36、74 行和 ranges/valid.js 第 6 行。validRange 会构造 Range。运行时导出移除候选 ${pkg.changes.length} 个。`,
		`3. [生产代码](${source}/src/utils.ts#L68) 在 \`src/utils.ts:${selection.call.line}:${selection.call.column}\` 调用 validRange。[原始断言](${source}/__tests__/utils.test.ts#L37-L51) 对照 10 组预期值，含预发布、通配符及两个非法输入。只验证返回的布尔值。第 258 行和其他调用未获本组断言验证。`,
		"",
		"## 四轮对照",
		"",
		"固定 Node 18.20.8、npm 10.8.2。每轮断网隔离，离线安装并禁用安装脚本，核实实际依赖树和解析入口。仅运行 utils.test.ts 的 validateVersion 组，每轮上限 600 秒。",
		"",
		"| 原始回执 | semver | 通过 / 跳过 | 返回语句 / 右侧分支命中 | tsc 退出码 | 毫秒 |",
		"|---|---|---:|---:|---:|---:|",
		...runs.map(
			(r) =>
				`| [${r.label}](${r.log}) | ${r.label.startsWith("A") ? from : to} | ${r.executed} / ${r.skipped} | ${r.statementHits} / ${r.branchHits?.[1]} | ${r.typecheck?.exit} | ${r.elapsedMs} |`,
		),
		"",
		`项目锁定 TypeScript ${typecheck.compiler}，四轮 \`tsc --noEmit\` 均无诊断。独立声明分析使用 TypeScript ${pkg.types.typescript}，配对生产调用 ${checked.pairedCalls.length} 处，签名变化 ${checked.signatureChanges} 处，新增源码诊断 ${checked.addedDiagnostics.length} 条。该分析保留双方共有的 ${checked.sharedDeclarationErrors.length} 条依赖声明错误，详见包差异。`,
		"",
		"## 静态定位与回放",
		"",
		`扫描 ${sites.scanned} 个源文件，保存 ${sites.all.length} 条定位记录，含 ${calls} 处生产调用。以下为执行前的[静态排序](close-setup-python-plan.json)前三行。没有用测试覆盖重排候选。`,
		"",
		...top.map(
			(s) =>
				`- [${s.file}:${s.line}:${s.column}](${source}/${s.file}#L${s.line}) · ${s.kind} · ${[s.localName, ...s.members].join(".")}`,
		),
		"",
		`执行合计 ${cost.elapsedMs} 毫秒，单轮项目目录最大 ${Math.max(...cost.diskBytes.map((n) => n ?? 0))} 字节，四份回执 ${cost.receiptBytes} 字节。模型请求 0 次。详见[执行账本](close-setup-python-audit.json)、[证据](evidence.json)、[轨迹](trace.jsonl)和[校验值](checksums.json)。`,
		"",
		`仓库根目录只读复算命令为 \`node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay ${id}\`。`,
	].join("\n");
	const sums = deliver(folder, command, body, evidence, events, [
		...files,
		...pkg.files,
		`upstream/semver-${from}.json`,
		`upstream/semver-${to}.json`,
		`snapshots/${pkg.ref}.json`,
	]);
	return {
		id,
		sums,
		static: sites.status,
		execution: execution.kind,
		types: diff.types,
		ranking: review.choice.kind,
		receipt: undefined,
		report: `experiments/npm-p0/acceptance/${id}/report.md`,
	};
}
