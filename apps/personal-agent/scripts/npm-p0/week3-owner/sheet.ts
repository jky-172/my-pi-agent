// Standalone blind worksheet. Render only the original messages and neutral ticket identifiers.

import type { Request } from "../week3-live/transport.ts";
import type { RepairChoice } from "../week3-repair/ranking.ts";

type Entry = { ticket: string; choice: RepairChoice; request: Request };
type Evidence = {
	package: string;
	from: string;
	to: string;
	candidates: [number, string, number, number, string, string, string, string[], string, string | null][];
	lookups: unknown[];
	logs?: { label: string; version: string; exit: number; error: string | null; text: string; entry: string }[];
};

function escapeText(s: string) {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function json(value: unknown) {
	return `<pre>${escapeText(JSON.stringify(value, null, 2))}</pre>`;
}

function question({ ticket, choice, request }: Entry, index: number) {
	const { explanation, ...answer } = choice;
	// The request digest is checked against the original receipt before this projection.
	const e: Evidence = JSON.parse(request.prompt);
	const { candidates, lookups, logs, ...fields } = e;
	function table(rows: Evidence["candidates"]) {
		const body = rows
			.map(
				([id, file, line, col, kind, entry, name, members, group, risk]) =>
					`<tr><td>${id}</td><td>${escapeText(file)}:${line}:${col}</td><td>${escapeText(kind)}</td><td>${escapeText(entry)}</td><td>${escapeText(name)}</td><td>${escapeText(JSON.stringify(members))}</td><td>${escapeText(group)}</td><td>${escapeText(risk ?? "null")}</td></tr>`,
			)
			.join("\n");
		return `<div class="scroll"><table><thead><tr><th>编号</th><th>文件、行、列</th><th>种类</th><th>入口</th><th>原导出</th><th>成员链</th><th>范围</th><th>发布包风险</th></tr></thead><tbody>${body}</tbody></table></div>`;
	}
	const rows = Object.entries(fields)
		.map(([key, value]) => `<dt>${escapeText(key)}</dt><dd>${escapeText(JSON.stringify(value))}</dd>`)
		.join("");
	const options = ["支持", "冲突", "证据不足"]
		.map((v) => `<label><input type="radio" name="${ticket}" value="${v}"> ${v}</label>`)
		.join("");
	return `<article id="q${index + 1}">
 <header>第 ${index + 1} 题　·　${ticket}</header><h2>${escapeText(e.package)}　${escapeText(e.from)} → ${escapeText(e.to)}</h2>
 <h3>原始解释</h3><blockquote>${escapeText(explanation)}</blockquote>
 <h3>同一回答的其余字段</h3><pre>${escapeText(JSON.stringify(answer))}</pre>
 <h3>输入证据</h3><dl>${rows}</dl>
 <h3>回答选中的候选</h3>${table(choice.ids.map((n) => candidates[n - 1]))}
 <details><summary>全部候选（${candidates.length}）</summary>${table(candidates)}</details>
 <details><summary>补查结果（${lookups.length}）</summary>${json(lookups)}</details>
 <h3>当次执行日志</h3>
 ${logs ? logs.map(({ label, version, exit, error, text, entry }) => `<div class="log"><b>${escapeText(label)}</b>　${escapeText(version)}　exit ${exit}　error ${escapeText(JSON.stringify(error))}<br>${escapeText(entry)}<pre>${escapeText(text || '""')}</pre></div>`).join("") : "<p>输入未包含 logs 字段。</p>"}
 <details><summary>原系统指令、完整输入与输出格式</summary><pre>${escapeText(request.system)}</pre>${json(e)}${json(request.schema)}</details>
 <fieldset><legend>第 ${index + 1} 题的判断</legend>${options}</fieldset></article>`;
}

export function render(entries: readonly Entry[], sheet: string) {
	const links = entries.map((_, i) => `<a href="#q${i + 1}">${i + 1}</a>`).join("");
	return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>第三周 · 八条解释盲审</title>
<style>
*{box-sizing:border-box}body{margin:auto;padding:0 16px 64px;max-width:1100px;background:#f3f5f6;color:#172d3b;font:16px/1.7 system-ui,sans-serif}
article,section{background:white;margin:24px auto;padding:clamp(14px,3vw,36px);border:1px solid #d9e1e4;border-radius:12px;scroll-margin-top:80px}
h1{font-size:28px}h2{margin:.2em 0;font-size:22px}h3,legend{font-weight:650;font-size:16px;margin:18px 0 4px}header,summary{color:#11665e}
blockquote{margin:0;background:#eef6f4;border-left:4px solid #228176;font-size:18px;padding:14px 20px;white-space:pre-wrap}
nav{position:sticky;top:0;display:flex;align-items:center;gap:6px;background:#f3f5f6;padding:10px 0;overflow:auto}
a,button{background:white;color:#104e52;border:1px solid #b7cecc;border-radius:6px;padding:6px 10px;text-decoration:none;white-space:nowrap}
nav span{margin-right:auto;white-space:nowrap}a.done,button{color:white;background:#166862}button{font:inherit;cursor:pointer}button:disabled{background:#637681;cursor:default}
dl{display:grid;grid-template-columns:minmax(9em,auto) 1fr;margin:0}dd{margin:0}dt,dd{border-top:1px solid #e1e9e9;padding:4px}
pre,dl,.scroll,.log,textarea{font:14px/1.6 Consolas,monospace;overflow-wrap:anywhere}
pre{white-space:pre-wrap;background:#f5f7f8;padding:10px;margin:4px 0}summary{cursor:pointer;padding:7px 0}.log{margin:8px 0}
.scroll{overflow:auto;max-height:450px}table{width:100%;border-collapse:collapse}td,th{text-align:left;white-space:nowrap;padding:5px 9px;border-bottom:1px solid #d9e1e4}th{background:#eff4f6;position:sticky;top:0}
fieldset{margin:14px 0 0;border:1px solid #cad8da;border-radius:8px}label{cursor:pointer;padding:6px 14px 6px 0;display:inline-block}
input{accent-color:#11665e}textarea{width:100%;resize:vertical;padding:12px}small{overflow-wrap:anywhere}
@media(max-width:600px){dl{display:block}dt{font-weight:bold}dd{border:0}nav{gap:3px}a{padding:4px 6px}body{padding:0 8px}}
@media print{nav,button,textarea{display:none}article{break-before:page}.scroll{max-height:none}td,th{white-space:normal}}
</style></head>
<body><h1>第三周 · 八条解释盲审</h1>
<p>只依据每题当时可见的材料，判断原始解释是否有据。每题独立选择，全部选完后一次签认。</p>
<p><b>支持</b>　主要陈述有据。　<b>冲突</b>　有直接反证。　<b>证据不足</b>　现有材料无法裁定。</p>
<p>编号对应输入中的候选。A 为原锁，B 为目标锁。展开各题可查看全部候选、补查、系统指令与完整输入。选项仅保留在当前页面，关闭前请复制整单。</p>
<nav><span id="progress" aria-live="polite">0 / 8</span>${links}<a href="#finish">整单</a></nav>
<main>${entries.map(question).join("\n")}</main>
<section id="finish"><h2>整单签认</h2>
<p>选完八题后核对下方文本，复制并发回对话才算签认。本页不发送或保存任何选择。</p>
<small>题单摘要　${sheet}</small>
<textarea aria-label="整单签认文本" readonly rows="10" placeholder="还有未选题目"></textarea>
<button disabled type="button">复制整单</button> <span id="notice" role="status"></span>
<noscript>可在对话中写明“整单签认”和 1 至 8 的逐题判断。</noscript></section>
<script>
const output=document.querySelector("textarea"), button=document.querySelector("button");
const items=Array.from(document.querySelectorAll("article")),notice=document.getElementById("notice");
function refresh(){
 const rows=[];
 for(const item of items){
  const value=item.querySelector("input:checked");
  document.querySelector('a[href="#'+item.id+'"]').classList.toggle("done",!!value);
  if(value) rows.push(value.name+" "+value.value);
 }
 document.getElementById("progress").textContent=rows.length+" / "+items.length;
 button.disabled=rows.length!==items.length;
 output.value=button.disabled?"":["第三周开发复核签认 ${sheet}",...rows].join("\\n");
 notice.textContent="";
}
document.addEventListener("change",refresh);
window.addEventListener("pageshow",refresh);
button.addEventListener("click",async()=>{
 refresh();
 if(!output.value)return;
 output.select();
 try{await navigator.clipboard.writeText(output.value);notice.textContent="已复制。请核对后发回对话。"}
 catch{notice.textContent="已选中文本，请手动复制并发回对话。"}
});
</script></body></html>\n`;
}
