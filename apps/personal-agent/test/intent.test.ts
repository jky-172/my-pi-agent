// Resolve natural-language requests without a database, model, project files or network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseUpgradeIntent } from "../src/agent/intent.ts";

const project = { projectId: "project-b" };
const previous = { ...project, packageName: "example-sdk", targetVersion: "2.0.0" };
const url = "https://github.com/eemeli/yaml/releases/tag/v2.9.1";

test("A. Analyze the requested upgrade with a host-confirmed project only", () => {
	const request = "帮我分析 example-sdk 从当前版本升级到 2.0.0\n是否会影响项目。";
	assert.deepEqual(parseUpgradeIntent(request, project), { kind: "analyze_upgrade", ...previous });
	assert.partialDeepStrictEqual(parseUpgradeIntent(request), {
		kind: "clarify",
		missing: ["projectId"],
		packageName: "example-sdk",
		targetVersion: "2.0.0",
	});
	assert.deepEqual(
		parseUpgradeIntent(
			"帮我分析 example-sdk 从当前安装版本升级到 2.0.0，会不会影响我的项目？如果有影响，请告诉我需要修改哪些位置。",
			project,
		),
		{ kind: "analyze_upgrade", ...previous },
	);
});

test("B. A release can be specified by a registered URL or by the package and target version", () => {
	const request = "帮我看看这个 Release 会不会影响当前项目。";
	assert.partialDeepStrictEqual(parseUpgradeIntent(request, project), {
		kind: "clarify",
		missing: ["packageName", "targetVersion"],
	});
	const expected = {
		kind: "analyze_upgrade",
		projectId: "pi",
		packageName: "yaml",
		targetVersion: "2.9.1",
		releaseUrl: url,
	};
	assert.deepEqual(parseUpgradeIntent(request + url, { projectId: "pi" }), expected);
	assert.deepEqual(parseUpgradeIntent(`Release URL: ${url}`, { projectId: "pi" }), expected);
	assert.deepEqual(parseUpgradeIntent(request, { projectId: "pi", releaseUrl: url }), expected);
	assert.deepEqual(parseUpgradeIntent(request, previous), { kind: "analyze_upgrade", ...previous });
});

test("C. Ask for only the target version, then accept that field without another full request", () => {
	const answer = parseUpgradeIntent("分析一下 axios 升级有没有风险。", previous);
	assert.equal(answer.kind, "clarify");
	assert.deepEqual(answer.missing, ["targetVersion"]);
	assert.equal(answer.packageName, "axios");
	assert.doesNotMatch(answer.question, /包名|项目/);
	assert.deepEqual(parseUpgradeIntent("目标版本是 v1.9.0", answer), {
		kind: "analyze_upgrade",
		...project,
		packageName: "axios",
		targetVersion: "1.9.0",
	});
});

test("D. The next release cannot be guessed from a previous target or release URL", () => {
	for (const text of ["那下一个版本呢？", "下个版本", "下一版", "最新版本呢"]) {
		const answer = parseUpgradeIntent(text, {
			projectId: "pi",
			packageName: "yaml",
			targetVersion: "2.9.1",
			releaseUrl: url,
		});
		assert.equal(answer.kind, "clarify");
		assert.equal(answer.projectId, "pi");
		assert.equal(answer.packageName, "yaml");
		assert.deepEqual(answer.missing, ["targetVersion"]);
		assert.equal(answer.targetVersion, undefined);
		assert.equal(answer.releaseUrl, undefined);
	}
});

test("E. A vague request requires clarification, even with a complete prior exchange", () => {
	assert.partialDeepStrictEqual(parseUpgradeIntent("帮我看看。"), {
		kind: "clarify",
		missing: ["projectId", "packageName", "targetVersion"],
	});
	assert.equal(parseUpgradeIntent("帮我看看。", previous).kind, "clarify");
});

test("F. Reject batch analysis, automatic writes and subscriptions before use of the confirmed target", () => {
	for (const request of [
		"分析项目中的所有依赖。",
		"分析项目中的全部 npm 包。",
		"升级所有依赖并自动修复代码",
		"分析 axios 和 yaml 到 2.0.0 的影响",
		"升级 example-sdk 到 2.0.0 并修复代码",
		"订阅 example-sdk",
	])
		assert.equal(parseUpgradeIntent(request, previous).kind, "unsupported");
});

test("a requested project cannot change a grant or provide one", () => {
	for (const text of ["分析项目 project-a 的 example-sdk 升级到 2.0.0", "换到其他项目分析", "projectId=other"]) {
		assert.equal(parseUpgradeIntent(text, previous).kind, "unsupported");
		assert.equal(parseUpgradeIntent(text).kind, "unsupported");
	}
	assert.partialDeepStrictEqual(parseUpgradeIntent("分析 example-sdk@2.0.0", { projectId: "../private" }), {
		kind: "clarify",
		missing: ["projectId"],
	});
});

test("accept scoped packages and explicit ranges without deriving an installed version from the user's text", () => {
	for (const text of ["分析 @scope/sdk@2.0.0", "分析 @scope/sdk 从 1.0.0 升级到 v2.0.0"]) {
		assert.deepEqual(parseUpgradeIntent(text, project), {
			kind: "analyze_upgrade",
			...project,
			packageName: "@scope/sdk",
			targetVersion: "2.0.0",
		});
	}
});

test("an invalid or ambiguous target never falls back to a valid old version", () => {
	for (const value of ["2.0", "2.0.0-rc.1", "2.0.0+build", "latest", "^2.0.0", "01.0.0", "2.0.0 或 3.0.0"]) {
		const answer = parseUpgradeIntent(`分析 example-sdk 升级到 ${value}`, previous);
		assert.equal(answer.kind, "clarify");
		assert.deepEqual(answer.missing, ["targetVersion"]);
	}
});

test("reject non-canonical and unknown release links without reflecting sensitive URL contents", () => {
	for (const link of [
		url.replace("https:", "http:"),
		url.replace("github.com", "github.com.invalid"),
		url.replace("github.com", "user:private@github.com"),
		url.replace("eemeli", "unknown"),
		url.replace("eemeli", "private/../eemeli"),
		`${url}?token=private`,
		`${url}#private`,
		`${url}-rc.1`,
		`${url} ${url}`,
		"https://github.com/synthetic/example-sdk/releases/tag/v2.0.0",
	]) {
		const answer = parseUpgradeIntent(`看看这个 Release ${link}`, project);
		assert.equal(answer.kind, "clarify");
		assert.deepEqual(answer.missing, ["releaseUrl"]);
		assert.equal(answer.releaseUrl, undefined);
		assert.doesNotMatch(answer.question, /private/);
	}
});

test("a URL, a package and a version in one request must agree", () => {
	for (const text of [`分析 axios 2.9.1 ${url}`, `分析 yaml 2.9.2 ${url}`])
		assert.partialDeepStrictEqual(parseUpgradeIntent(text, project), {
			kind: "unsupported",
			reason: "release_conflict",
		});
});
