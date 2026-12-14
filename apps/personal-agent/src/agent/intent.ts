// Resolve one read-only upgrade request before opening a project, database or model session.
import { compile } from "@earendil-works/pi-schema";
import { upstreams } from "../tools/fetch-release-range.ts";
import { packageNameSchema, stable } from "../tools/protocol.ts";

type Target = { projectId: string; packageName: string; targetVersion: string; releaseUrl?: string };
export type UpgradeIntent =
	| ({ kind: "analyze_upgrade" } & Target)
	| ({ kind: "clarify"; missing: (keyof Target)[]; question: string } & Partial<Target>)
	| { kind: "unsupported"; reason: string; message: string };

const npmName = compile(packageNameSchema);
const fields = {
	projectId: "已授权的项目",
	packageName: "npm 包名",
	targetVersion: "目标稳定版本号（如 2.0.0）",
	releaseUrl: "已登记仓库的 GitHub Release 链接",
};

// The host supplies only fields confirmed for this user and project in the current exchange.
export function parseUpgradeIntent(text: string, confirmed: Partial<Target> = {}): UpgradeIntent {
	if (
		text.length > 1024 ||
		/(?:所有|全部)\s*(?:npm\s*)?(?:依赖|包)|批量|自动修复|修复代码|直接修改|帮我修改|安装依赖|订阅|提醒/i.test(text)
	)
		return {
			kind: "unsupported",
			reason: "scope",
			message: "当前仅支持单个 npm 包的只读分析，请指定包名和目标版本。",
		};

	const known: Partial<Target> = {};
	if (confirmed.projectId && /^[a-z0-9][a-z0-9-]{0,127}$/.test(confirmed.projectId))
		known.projectId = confirmed.projectId;
	const urls = text.match(/[a-z][a-z0-9+.-]*:\/\/[!-~]+/gi) ?? [];
	if (urls.length > 1) return clarify(known, ["releaseUrl"]);
	const [suppliedUrl] = urls;
	const query = suppliedUrl ? text.replace(suppliedUrl, "") : text;
	if (/切换项目|另一个项目|其他项目|其它项目|项目\s*(?:[:：=]|[a-z0-9_-]+)|projectId\b/i.test(query))
		return {
			kind: "unsupported",
			reason: "project_selection",
			message: "请先在宿主中确认项目，文字不能切换授权范围。",
		};

	const next = /下(?:一)?个版本|下一版|最新版/.test(query);
	const tokens =
		query
			.replace(/(?:从|当前版本)\s*v?\d+\.\d+\.\d+\s*(?=升级|升到|到|至)/g, "")
			.match(/[a-zA-Z0-9_.@:/~#%+=\\^-]+/g) ?? [];
	const names = new Set<string>();
	const versions = new Set<string>();
	for (const token of tokens) {
		if (/^(release|npm|url):?$/i.test(token)) continue;
		const separator = token.lastIndexOf("@");
		const name = separator > 0 ? token.slice(0, separator) : token;
		if (separator > 0) versions.add(token.slice(separator + 1).replace(/^v/, ""));
		else if (/^[~^=]?v?\d/.test(token) || token === "latest") {
			versions.add(token.replace(/^v/, ""));
			continue;
		}
		if (!npmName.check(name)) return clarify(known, ["packageName"]);
		names.add(name);
	}

	if (names.size > 1)
		return { kind: "unsupported", reason: "multiple_packages", message: "请一次指定一个需要分析的 npm 包。" };
	const [name] = names;
	const [version] = versions;
	const changed = name && confirmed.packageName && name !== confirmed.packageName;
	// A different package or an unknown next release must never inherit the previous target.
	const releaseUrl = suppliedUrl ?? (next || changed || version ? undefined : confirmed.releaseUrl);
	const release = releaseUrl ? parseRelease(releaseUrl) : undefined;
	if (releaseUrl && !release) return clarify(known, ["releaseUrl"]);
	const packageName = name ?? confirmed.packageName ?? release?.packageName;
	const targetVersion = version ?? release?.targetVersion ?? (next || changed ? undefined : confirmed.targetVersion);
	if (release && (packageName !== release.packageName || targetVersion !== release.targetVersion))
		return {
			kind: "unsupported",
			reason: "release_conflict",
			message: "包名或版本与 Release 冲突，请确认同一条发布记录。",
		};

	const missing: (keyof Target)[] = [];
	if (!known.projectId) missing.push("projectId");
	if (packageName && npmName.check(packageName)) known.packageName = packageName;
	else missing.push("packageName");
	if (targetVersion && stable.check(targetVersion) && versions.size < 2) known.targetVersion = targetVersion;
	else missing.push("targetVersion");
	if (releaseUrl) known.releaseUrl = releaseUrl;
	if (!known.projectId || !known.packageName || !known.targetVersion) return clarify(known, missing);
	if (!name && !version && !suppliedUrl && !/分析|升级|影响|风险|release/i.test(query))
		return { kind: "clarify", missing: [], question: "你想分析这个依赖的升级影响吗？", ...known };
	return {
		kind: "analyze_upgrade",
		projectId: known.projectId,
		packageName: known.packageName,
		targetVersion: known.targetVersion,
		...(releaseUrl && { releaseUrl }),
	};
}

function clarify(known: Partial<Target>, missing: (keyof Target)[]): UpgradeIntent {
	return { kind: "clarify", missing, question: `请确认${missing.map((key) => fields[key]).join("、")}。`, ...known };
}

// A link only identifies an already registered upstream. No URL from the request is fetched.
function parseRelease(url: string) {
	const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/releases\/tag\/v?([\d.]+)$/.exec(url);
	if (!match || !stable.check(match[2]) || match[1].startsWith("synthetic/")) return;
	const registered = upstreams.filter((entry) => entry.repository === match[1] && entry.tag === "version");
	if (registered.length === 1) return { packageName: registered[0].packageName, targetVersion: match[2] };
}
