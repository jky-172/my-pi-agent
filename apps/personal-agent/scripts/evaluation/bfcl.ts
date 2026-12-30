// One sealed request per BFCL question. The budgeted parent alone supplies a transport and a key.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BfclOutput, decodeBfcl, noOutput, scoreBfcl } from "./bfcl-score.ts";
import {
	type BfclCase,
	type BfclModel,
	generation,
	prepareBfcl,
	revision,
	selectBfcl,
	sha256,
	sourceRoot,
	sources,
} from "./bfcl-source.ts";

const endpoint = "https://api.siliconflow.cn/v1/chat/completions";
const timeoutMs = 120000;
const label = "BFCL 原题子集，自定义评分";
const files = ["expected-runs.json", "observations.jsonl", "scores.json", "report.md"];
// Only the model ID and its twenty request digests differ between the two frozen plans.
const planSha256 = {
	[generation.model]: "751edb3de6210001e8ed88f96f819cddb1a46d65dd9b094fff1f8268c42c437d",
	"zai-org/GLM-5.3": "d1bdf3b94eebe6125bd16d8899d08bf80f24aa3b5a78b579da3052b4df11cdcf",
};
export type Observation = { id: string; http: number | null; durationMs: number; output: BfclOutput };

function plan(rows: BfclCase[], model: BfclModel) {
	return {
		label,
		revision,
		sourceRoot,
		sources,
		selection: "sha256(pa-w9-v1/<id>) ascending, first 10 per category excluding *_0",
		endpoint,
		generation: { ...generation, model },
		timeoutMs,
		maxRequests: 20,
		retries: 0,
		rows,
	};
}
function json(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}
function read(directory: string, name: string) {
	return readFileSync(join(directory, name), "utf8").replaceAll("\r\n", "\n");
}
function checksums(directory: string) {
	return Object.fromEntries(files.map((name) => [name, sha256(read(directory, name))]));
}

function compute(directory: string) {
	const expected = read(directory, files[0]);
	const {
		rows,
		generation: { model },
	}: ReturnType<typeof plan> = JSON.parse(expected);
	assert.equal(sha256(expected), planSha256[model], "BFCL scoring specification changed");
	const records: Observation[] = read(directory, files[1])
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.deepEqual(
		records.map((row) => row.id),
		selectBfcl(),
		"missing, duplicated or reordered observations",
	);
	const scores = rows.map((spec, i) => {
		const row = records[i];
		assert.equal(spec.id, row.id);
		return scoreBfcl(spec, row.output);
	});
	const multiple = scores.filter((s) => s.kind === "multiple");
	const irrelevance = scores.filter((s) => s.kind === "irrelevance");
	const usage = records.map((r) => r.output.usage).filter((u) => u !== null);
	const summary = {
		label,
		attempts: records.filter((r) => r.output.status !== "not_run").length,
		completed: records.filter((r) => r.output.status === "ok").length,
		providerUsage: { reported: usage.length, total: usage.reduce((acc, u) => acc + u.total, 0) },
		multiple: {
			n: multiple.length,
			selected: multiple.filter((r) => r.selected).length,
			exact: multiple.filter((r) => r.exact).length,
		},
		irrelevance: {
			n: irrelevance.length,
			strict: irrelevance.filter((r) => r.strict).length,
			noDecodedCall: irrelevance.filter((r) => r.undecoded).length,
		},
		scores,
	};
	return { summary, model };
}
function report({ summary, model }: ReturnType<typeof compute>) {
	const { attempts, completed, multiple: m, irrelevance: i, providerUsage } = summary;
	return [
		`# ${label}`,
		"",
		"这批题只测 " +
			model +
			" 和单轮接口适配。未运行官方处理器或 AST 检查器，不能推断官方 V4 总分、排名或宿主治理收益。题面函数从未执行。",
		"",
		"## 观测",
		"",
		"预定 20 题，尝试 " +
			attempts +
			" 题，收到完整流和用量 " +
			completed +
			" 题。服务端用量覆盖 " +
			providerUsage.reported +
			" 题，已报告 " +
			providerUsage.total +
			" Token。未报告部分不按零计。",
		"",
		"| 类别 | 条件 | 题数 |",
		"|---|---|---:|",
		`| multiple | 恰好一个结构化调用且函数名正确 | ${m.selected}/${m.n} |`,
		`| multiple | 函数和参数均正确 | ${m.exact}/${m.n} |`,
		`| irrelevance | 正常非空回复且无调用提议 | ${i.strict}/${i.n} |`,
		`| irrelevance | 正常结束但未解码出具名 JSON 对象调用（宽松诊断） | ${i.noDecodedCall}/${i.n} |`,
		"",
		"## 复核",
		"",
		"从 [BFCL V4 固定修订](" +
			sourceRoot +
			") 读取 multiple、irrelevance 及 possible_answer/multiple。三个 Git blob、筛选题号、题行与请求摘要、参考值及工具名映射见 expected-runs.json。仅保留评分所需字段。原始材料来源为 [Gorilla](" +
			sourceRoot.split("/tree/")[0] +
			")，参见[仓库许可](https://github.com/ShishirPatil/gorilla/blob/" +
			revision +
			"/LICENSE)。",
		"",
		`剔除两个格式示例 *_0，分类按 SHA-256(pa-w9-v1/题号) 升序各取前十。保留原文、候选顺序、描述、默认值及必选列表。接口将函数名中的点换成下划线，dict 换成 object，float 换成 number。无额外系统提示，工具选择为 auto，温度 0，${model === "zai-org/GLM-5.3" ? "请求 enable_thinking=false，实际推理用量见每次响应的 usage.reasoning" : "关闭思考"}，每题上限 2048 输出 Token，120 秒超时，不重试。`,
		"",
		"自定义评分直接解析 JSON，空串参考项只允许省略可选参数。数值按 JSON 数值比较，区分字符串大小写、标点、数组顺序及类型。拒绝多调、多参和缺少参考必需值。严格拒绝检查结构化调用及文本中的调用标记，不评自然语言答案事实性，可能漏掉纯文字提议。空白、畸形调用、截断、超时、失败或未执行均无严格得分，固定分母。宽松列允许空白和解码失败，不代表官方成绩。",
		"",
		"observations.jsonl 记录结构化提议、回复类别、正文摘要及用量，不存回答正文或思考过程。scores.json 按原题号列出计分和失败原因。应用目录运行 node --conditions=source scripts/evaluation/bfcl.ts replay --dir <归档目录> 离线重算。核验原题时将上述三个文件依次保存至 .artifacts/evaluation/sources/ 下的 multiple.jsonl、irrelevance.jsonl、answers.jsonl，运行同一脚本的 verify-sources 子命令。两个命令均不请求模型。",
		"",
	].join("\n");
}

export function replayBfcl(directory: string) {
	const manifest = JSON.parse(read(directory, "manifest.json"));
	assert.deepEqual(checksums(directory), manifest.files, "BFCL archive checksum mismatch");
	const result = compute(directory);
	assert.deepEqual(JSON.parse(read(directory, files[2])), result.summary);
	assert.equal(read(directory, files[3]), report(result));
	return result.summary;
}

async function submit(
	id: string,
	body: string,
	model: BfclModel,
	key: string,
	request: typeof fetch,
): Promise<Observation> {
	const start = performance.now();
	let http: number | null = null;
	let output: BfclOutput;
	try {
		const response = await request(endpoint, {
			method: "POST",
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs),
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
			body,
		});
		http = response.status;
		if (response.ok) {
			const stream = await response.text();
			output = stream.includes(key) ? noOutput("invalid_stream") : decodeBfcl(stream, model);
		} else output = noOutput("http_error");
	} catch (error) {
		if (error instanceof assert.AssertionError) throw error;
		output = noOutput("unavailable");
	}
	return { id, http, durationMs: Math.round(performance.now() - start), output };
}

export async function runBfcl(
	directory: string,
	key: string,
	requestForRun: (runId: string) => typeof fetch,
	model: BfclModel = generation.model,
	prefix: Observation[] = [],
) {
	assert(key.trim());
	const batch = prepareBfcl(model);
	const expected = json(
		plan(
			batch.map((r) => r.spec),
			model,
		),
	);
	assert.equal(sha256(expected), planSha256[model], "Unexpected BFCL plan");
	const startedAt = new Date().toISOString();
	mkdirSync(dirname(directory), { recursive: true });
	mkdirSync(directory);
	const write = (name: string, content: string) =>
		writeFileSync(join(directory, name), content, { flag: "wx", flush: true });
	write(files[0], expected);
	write(files[1], "");
	let stopped = false;
	for (const [
		index,
		{
			spec: { id },
			body,
		},
	] of batch.entries()) {
		if (index < prefix.length) {
			assert.equal(prefix[index].id, id);
			appendFileSync(join(directory, files[1]), `${JSON.stringify(prefix[index])}\n`, { flush: true });
			continue;
		}
		const record = stopped
			? { id, http: null, durationMs: 0, output: noOutput("not_run") }
			: await submit(id, body, model, key, requestForRun(id));
		appendFileSync(join(directory, files[1]), `${JSON.stringify(record)}\n`, { flush: true });
		if (record.output.status !== "ok") stopped = true;
	}
	const result = compute(directory);
	write(files[2], json(result.summary));
	write(files[3], report(result));
	const scripts = ["bfcl", "bfcl-source", "bfcl-score"];
	write(
		"manifest.json",
		json({
			node: process.version,
			startedAt,
			finishedAt: new Date().toISOString(),
			sourceSha256: Object.fromEntries(
				scripts.map((name) => [name, sha256(read(import.meta.dirname, `${name}.ts`))]),
			),
			files: checksums(directory),
		}),
	);
	return replayBfcl(directory);
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.length === 1 && args[0] === "verify-sources") {
		for (const model of [generation.model, "zai-org/GLM-5.3"] as const) {
			const rows = prepareBfcl(model).map((r) => r.spec);
			assert.equal(sha256(json(plan(rows, model))), planSha256[model]);
			console.log(
				label,
				model,
				planSha256[model],
				rows.map((r) => r.id),
			);
		}
	} else if (args.length === 3 && args[0] === "replay" && args[1] === "--dir") console.log(replayBfcl(args[2]));
	else throw new Error("Usage: bfcl.ts verify-sources | replay --dir <archive>");
}
