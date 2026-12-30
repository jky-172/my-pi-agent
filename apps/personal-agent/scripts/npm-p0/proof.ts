// Join a fresh, log-blind static review to an independently verified, previously executed A/B task.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { compareApi } from "../../src/analysis/package-api.ts";
import { comparePackageTypes } from "../../src/analysis/package-types.ts";
import { load, save } from "../../src/analysis/store.ts";
import { readRelease } from "../../src/tools/fetch-release-range.ts";
import { safeRead } from "../../src/tools/project.ts";
import { authorize, type Prepared } from "./ab-plan.ts";
import { closeDigest, rankReview } from "./cited-review.ts";
import { bindOnline, packageFiles } from "./close-online.ts";
import { dir, prepareTask } from "./close-paired.ts";
import { checkTask } from "./close-replay.ts";
import { readDeclarations } from "./declaration-cache.ts";
import { base, type Frozen } from "./inputs.ts";
import { type Action, deliver, locations } from "./project-report.ts";
import { closeGrant, type Grant, hash } from "./projects.ts";
import { pythonProof } from "./python-proof.ts";
import { openArtifact } from "./registry.ts";
import { checksums, versions } from "./static.ts";
import { acceptance, verifiedPackages } from "./supplements.ts";

function packageDiff(p: Prepared, sourceGaps: string[]) {
	const {
		plan,
		prediction: { grant, task, api, input, ranked },
	} = p;
	const { packageName } = grant;
	const extra = task === "close-js-wacz" ? [] : verifiedPackages(p);
	const study = join(base, "days-6-8");
	const frozen: Frozen[] = JSON.parse(safeRead(study, "inputs.json"));
	const pair = frozen.find((f) => f.origin.grant.projectId === grant.projectId);
	const [a, b] = !pair
		? extra
		: [pair.locked, pair.target].map((ref, i) => {
				assert(ref);
				const raw = task === closeGrant.analysisId ? safeRead(dir, packageFiles[i]) : load(study, ref);
				const lock = i ? p.right.root : p.left.root;
				return openArtifact(JSON.parse(raw), packageName, lock.version, lock);
			});
	const declarations = task === closeGrant.analysisId ? extra[0] : null;
	const entries = (api?.entries ?? [{ entry: packageName, mode: "require" as const }]).map(({ entry, mode }) =>
		compareApi(packageName, entry, mode, a.files, b.files),
	);
	if (api) {
		assert.equal(api.before.sha256, a.ref.sha256);
		assert.equal(api.after.sha256, b.ref.sha256);
		assert.deepEqual(entries, api.entries, "api_mismatch");
	}
	const client = {
		files: Object.entries(plan.sources)
			.filter(([file]) => file !== ".eslintrc.json")
			.map(([file, source]) => ({ file, source })),
		manifest: plan.sides.A.manifest,
		snapshot: ranked[0]?.snapshot ?? input,
		gaps: sourceGaps,
	};
	const context = declarations ? readDeclarations(p) : undefined;
	const types = comparePackageTypes(packageName, client, a.files, b.files, declarations?.files, context);
	const key = {
		packageName,
		before: a.ref.sha256,
		after: b.ref.sha256,
		analyzer: versions.packages,
		typescript: types.typescript,
		conditions: entries.map((e) => ({ entry: e.entry, mode: e.mode, before: e.before.route, after: e.after.route })),
		checker: types.version,
		config: types.configSha256,
		library: types.standardLibrarySha256,
		companion: declarations?.ref.sha256 ?? null,
		...(context && { declarations: context.sha256 }),
		client: client.snapshot,
	};
	return {
		version: "package-evidence-1",
		key,
		before: a.ref,
		after: b.ref,
		entries,
		companion: declarations?.ref ?? null,
		types,
	};
}

export async function proof(
	root: string,
	id: string,
	allowed: Grant[],
	command: Action,
	projectId?: string,
	policy?: string,
) {
	if (id === "proof-setup-python") return pythonProof(allowed, command, projectId, policy);
	const task = `close-${id.slice("proof-".length)}`;
	const { grant } = authorize(task, allowed);
	assert.equal(id, `proof-${grant.projectId}`);
	assert(
		command === "analyze"
			? projectId === grant.projectId && policy === (task === closeGrant.analysisId ? "review" : "static")
			: !projectId && !policy,
		"request_conflict",
	);
	const folder = join(acceptance, id);
	if (command === "resume") assert(existsSync(folder) || existsSync(join(root, id, "wire.jsonl")), "unknown_run");
	const raw = safeRead(dir, "checksums.json");
	assert.equal(hash(raw), closeDigest, "untrusted_parent");
	const parent: Record<string, string> = JSON.parse(raw);
	const p = await prepareTask(task, allowed);
	const sourceGaps = p.prediction.gaps;
	const online = task === closeGrant.analysisId ? await bindOnline(p) : null;
	authorize(task, allowed);
	const { from, to, release, origin } = p.prediction;
	assert.equal(hash(safeRead(dir, `${task}-plan.json`)), parent[`${task}-plan.json`]);
	assert.deepEqual(JSON.parse(safeRead(dir, `${task}-plan.json`)), p.prediction, "prediction_changed");
	const packages = packageDiff(p, sourceGaps);
	const text = `${JSON.stringify(packages, null, 2)}\n`;
	const ref = hash(text);
	if (command !== "replay" && !existsSync(join(folder, "checksums.json"))) save(folder, text);
	assert.equal(hash(load(folder, ref)), ref);
	const sites = locations(p);
	const review = await rankReview(p, root, folder, allowed, command);
	authorize(task, allowed);
	const trial = checkTask(p);
	for (const [name, digest] of Object.entries(checksums(dir, trial.names)))
		assert.equal(parent[name], digest, "parent_changed");
	const { execution, runs } = trial.evidence;
	const paired = packages.types.comparison;
	const diff = {
		ref,
		key: packages.key,
		types: packages.types.status,
		...(paired && {
			callComparison: {
				calls: paired.pairedCalls.length,
				changes: paired.signatureChanges,
				addedDiagnostics: paired.addedDiagnostics.length,
				commonErrors: paired.sharedDeclarationErrors.length,
			},
		}),
		gaps: packages.types.gaps,
		addedDiagnostics: packages.types.status === "compared" ? packages.types.addedDiagnostics.length : null,
		candidates: packages.types.status === "compared" ? packages.types.candidates.length : null,
		changes: packages.entries.flatMap((e) => e.changes.map((c) => ({ entry: e.entry, mode: e.mode, ...c }))),
	};
	const evidence = {
		version: "project-evidence-1",
		id,
		grant,
		from,
		to,
		parent: { task, digest: closeDigest, input: p.prediction.input },
		origin,
		release,
		online,
		diff,
		sites,
		review,
		execution: trial.evidence,
		executionCost: trial.cost,
	};
	const trace = [
		{ kind: "input", id, grant, parent: evidence.parent },
		{ kind: "release", origin, release },
		{ kind: "packages", ref },
		{ kind: "locations", scanned: sites.scanned, sites: sites.all.length },
		...(review?.receipt?.attempts ?? []).map((attempt) => ({ kind: "location_attempt", attempt })),
		{ kind: "ranking", mode: review?.choice.kind ?? "unavailable", receipt: review?.receipt?.sha256 ?? null },
		...trial.trace.map((r) => ({ kind: "archived_check", ...r })),
		{ kind: "result", id, static: sites.status, execution },
	];
	const top = review?.choice.sites ?? [];
	const aboutSite = (s: (typeof top)[number]) => {
		const hits = runs.flatMap((r) =>
			r.kind === "jest" ? r.calls.filter((c) => c.site === s.evidenceRef).map((c) => c.statementHits) : [],
		);
		const coverage = hits.length ? ` 所在语句各轮命中 ${hits.join("、")} 次。` : "";
		if (!s.release) return coverage;
		assert(online);
		const note = readRelease(join(dir, "retry/live", online.id), s.release.ref).release;
		return ` [发布原文](${note.releaseUrl}) · [快照](../../closeout/retry/live/${online.id}/snapshots/${s.release.ref}.json)。${coverage}`;
	};
	const trialLine = (r: (typeof runs)[number]) => {
		switch (r.kind) {
			case "load":
				return `加载失败，执行 ${r.executed} 项，独立探针${r.probe ? "已核实" : "未核实"}`;
			case "install":
				return `${r.code}，${r.diagnostic}`;
			case "lint":
				return `${r.checkedFiles} 个文件，${r.errors} 个错误`;
			case "gap":
				return r.reason;
			case "jest":
			case "esm":
				return `执行 ${r.executed}，跳过 ${r.skipped}`;
		}
	};
	const body = [
		`# ${grant.repo} · ${grant.packageName} ${from} → ${to}`,
		"",
		`提交 \`${grant.sha}\`。本次复核使用归档源码和原 A/B 回执。执行日志未提供给排序模型。`,
		"",
		"## 结论",
		"",
		`静态定位 \`${sites.status}\`，执行验证 \`${execution.kind}\`。`,
		execution.kind === "regression"
			? `两轮基线通过，升级后均在加载阶段失败。\`${execution.signature}\`。不能据此声称后续调用已执行。`
			: execution.kind === "not_reproduced"
				? "两侧各两轮通过，只涵盖所选检查。未命中的语句仍待验证。"
				: `证据不足，原因 \`${execution.reason}\`。不得确认兼容或归因。`,
		`Release ${release?.refs.length ?? 0} 条，${release ? `覆盖 ${release.coverage.status}，缺口 ${release.coverage.gaps.join("、") || "无记录"}，版本历史 ${release.coverage.versionHistory}` : "未登记上游"}。`,
		`两版 npm 包已核对锁文件与 SHA-512。[包差异](snapshots/${ref}.json)记录 ${diff.changes.length} 个运行时导出候选。类型检查 ${diff.types}，${diff.types === "compared" ? `签名候选 ${diff.candidates} 个，新增诊断 ${diff.addedDiagnostics} 条` : `缺口 ${diff.gaps.join("、")}`}。`,
		...(paired
			? [
					`使用分析器 TypeScript ${packages.types.typescript}，项目锁定 ${p.left.tree["node_modules/typescript"].version}。两端配对 ${paired.pairedCalls.length} 处调用，签名变化 ${paired.signatureChanges} 处，观察到项目源码新增诊断 ${paired.addedDiagnostics.length} 条。两端共有 ${paired.sharedDeclarationErrors.length} 条相同的依赖声明错误，全项目编译结论保留未知。`,
				]
			: []),
		"",
		"## 位置与依据",
		"",
		`扫描 ${sites.scanned} 个文件，保留 ${sites.all.length} 条定位记录，涉及 ${sites.distinctLines} 个文件行。按文件和行去重展示前三项。排序来源为 ${review?.choice.kind ?? "无候选"}。`,
		...(sites.configRef ? [`仅发现插件配置 \`${sites.configRef}\`，没有可核实的调用。`] : []),
		...top.map((s) => `- \`${s.file}:${s.line}:${s.column}\` · ${s.explanation}${aboutSite(s)}`),
		...(review?.receipt
			? [
					`\n本次[排序复测](${review.receipt.name})发出 ${review.receipt.cost.requests} 次请求，补查 ${review.receipt.cost.tools} 次，估算费用 ${review.receipt.cost.estimatedCny ?? "未知"} 元。`,
					`原发布说明审查采纳 ${online?.changes?.length ?? 0}/${online?.findings.length ?? 0} 条，判断为 ${online?.impact?.kind ?? "未知"}。排序引用仅作定位线索。`,
				]
			: []),
		"",
		"## 执行与回放",
		"",
		...runs.map((r) => `- [${r.label}](../../closeout/${task}-${r.label}.json) · ${r.kind} ${trialLine(r)}`),
		"",
		`原执行合计 ${trial.cost.elapsedMs} 毫秒。详见 [证据](evidence.json)、[轨迹](trace.jsonl) 和 [校验值](checksums.json)。`,
		"",
		`在仓库根目录运行 \`node --permission --allow-fs-read=* --conditions=source apps/personal-agent/scripts/npm-p0/project.ts replay ${id}\`。`,
	].join("\n");
	const sums = deliver(folder, command, body, evidence, trace, [
		`snapshots/${ref}.json`,
		...(review?.receipt ? [review.receipt.name] : []),
	]);
	return {
		id,
		sums,
		static: sites.status,
		execution: execution.kind,
		types: diff.types,
		ranking: review?.choice.kind,
		reason: review?.choice.reason,
		receipt: review?.receipt?.cost,
		report: `experiments/npm-p0/acceptance/${id}/report.md`,
	};
}
