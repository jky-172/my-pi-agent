// One loopback listener per trusted user, sharing the guarded service with the scheduler.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { compile, obj } from "@earendil-works/pi-schema";
import type { Agent } from "../runtime/startup.ts";
import { workbenchSession } from "../runtime/workbench.ts";
import { AnalysisError } from "../tools/protocol.ts";
import { workbenchSessionHeader } from "./contracts.ts";
import type { WorkbenchHost } from "./offline.ts";
import { workbench } from "./workbench.ts";

const assets = new Map([
	["/", ["web/index.html", "text/html"]],
	["/style.css", ["web/style.css", "text/css"]],
	["/app.js", ["dist/app.js", "text/javascript"]],
]);
const empty = compile(obj({}));
const maxBody = 16 * 1024;

export async function listenWorkbench(agent: Agent, host: WorkbenchHost, ownerId: string, port: number) {
	const sessionId = await workbenchSession(agent.harness, agent.directory, ownerId);
	const api = workbench(agent, host, ownerId);
	const active = new Set<Promise<void>>();
	const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
		const pending = handle(req, res)
			.catch((error: unknown) => fail(res, error))
			.finally(() => active.delete(pending));
		active.add(pending);
	});
	server.listen(port, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("loopback_listener_required");
	const authority = `127.0.0.1:${address.port}`;
	const origin = `http://${authority}`;

	async function handle(req: IncomingMessage, res: ServerResponse) {
		res.setHeader("Cache-Control", "no-store");
		res.setHeader("Referrer-Policy", "no-referrer");
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
		res.setHeader(
			"Content-Security-Policy",
			"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:",
		);
		const path = req.url ?? "";
		const site = req.headers["sec-fetch-site"];
		const source = req.headers.origin;
		if (
			req.headers.host !== authority ||
			(source !== undefined && source !== origin) ||
			(site !== undefined && site !== "same-origin" && site !== "none") ||
			(req.method === "POST" && source !== origin)
		) {
			req.resume();
			return json(res, 403, { error: "origin_denied", message: "请从本地工作台访问。" });
		}
		const asset = assets.get(path);
		if (req.method === "GET" && asset) {
			const data = readFileSync(join(import.meta.dirname, "../..", asset[0]));
			res.writeHead(200, { "Content-Type": `${asset[1]}; charset=utf-8` });
			res.end(data);
			return;
		}
		if (path === "/favicon.ico") {
			res.writeHead(204);
			res.end();
			return;
		}
		// An old tab can still reach this origin after a different directory takes over its port.
		const expected = req.headers[workbenchSessionHeader];
		if ((req.method === "POST" || expected !== undefined) && expected !== sessionId) {
			req.resume();
			return json(res, 409, {
				error: "workbench_session_mismatch",
				message: "工作台会话不匹配，本次请求已拒绝。请重新打开工作台。",
			});
		}
		let value: unknown;
		if (req.method === "GET") value = await get(path);
		else if (req.method === "POST") {
			if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) {
				req.resume();
				return json(res, 415, { error: "invalid_type", message: "需要 JSON 请求。" });
			}
			value = await post(path, await body(req));
		} else {
			req.resume();
			return json(res, 405, { error: "method_denied", message: "不支持该请求方法。" });
		}
		if (value === undefined) return json(res, 404, { error: "not_found", message: "记录不存在或权限已失效。" });
		if (path === "/api/projects") res.setHeader(workbenchSessionHeader, sessionId);
		if (path.endsWith("/export")) res.setHeader("Content-Disposition", 'attachment; filename="feedback.json"');
		json(res, 200, value);
	}

	async function get(path: string) {
		switch (path) {
			case "/api/projects":
				return api.projects();
			case "/api/tasks":
				return api.history.list();
			case "/api/inbox":
				return api.notifications();
			case "/api/inbox/pending":
				return api.pending();
			case "/api/subscriptions":
				return api.subscriptions();
		}
		const improvements = /^\/api\/evolution\/([a-z0-9][a-z0-9-]{0,127})$/.exec(path);
		if (improvements) return api.improvements(improvements[1]);
		const task = /^\/api\/tasks\/([1-9]\d{0,15})(\/trace)?$/.exec(path);
		if (task && Number.isSafeInteger(Number(task[1])))
			return task[2] ? api.history.trace(Number(task[1])) : api.history.get(Number(task[1]));
		const report = /^\/api\/reports\/(report-[1-9]\d{0,15})(\/feedback)?$/.exec(path);
		if (report) return report[2] ? api.corrections.list(ownerId, report[1]) : api.history.report(report[1]);
		const feedback = /^\/api\/feedback\/([a-f0-9-]{36})(\/export)?$/.exec(path);
		if (feedback)
			return feedback[2]
				? api.corrections.redacted(ownerId, feedback[1])
				: api.corrections.get(ownerId, feedback[1]);
	}

	async function post(path: string, input: unknown) {
		if (path === "/api/chat") return api.chat(input);
		if (path === "/api/subscriptions/proposals") return api.propose(input);
		const report = /^\/api\/reports\/(report-[1-9]\d{0,15})\/feedback$/.exec(path);
		if (report) return api.corrections.submit(ownerId, report[1], input);
		if (!empty.check(input)) throw new AnalysisError("invalid_input", "unexpected_fields");
		const operation = /^\/api\/operations\/([a-f0-9-]{36})\/(confirm|reject|cancel)$/.exec(path);
		if (operation) return api.operations(operation[1], operation[2]);
		const notice = /^\/api\/inbox\/(notification-[1-9]\d{0,15})\/read$/.exec(path);
		if (notice) return api.markRead(notice[1]);
	}

	return {
		origin,
		async close() {
			const closed = once(server, "close");
			server.close();
			server.closeAllConnections();
			await closed;
			// A disconnected client can still have a submission in the Durable transaction queue.
			await Promise.allSettled(active);
		},
	};
}

async function body(req: IncomingMessage): Promise<unknown> {
	let total = 0;
	const chunks: Buffer[] = [];
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		total += chunk.length;
		if (total > maxBody) {
			req.resume();
			throw new AnalysisError("invalid_input", "too_large");
		}
		chunks.push(chunk);
	}
	try {
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
	} catch {
		throw new AnalysisError("invalid_input", "invalid_json");
	}
}

function fail(res: ServerResponse, error: unknown) {
	if (res.destroyed || res.headersSent) return;
	if (error instanceof AnalysisError) {
		if (error.code === "scope_denied")
			return json(res, 404, { error: "not_found", message: "记录不存在或权限已失效。" });
		if (error.code === "request_conflict") {
			if (error.message === "reconfirm_subscription")
				return json(res, 409, {
					error: "reconfirm_subscription",
					message: "确认内容已过期，请刷新订阅并重新生成候选。",
				});
			return json(res, 409, { error: error.code, message: "请求与现有记录冲突，请检查当前状态。" });
		}
		if (error.message === "too_large")
			return json(res, 413, { error: "too_large", message: "请求内容超过 16 KiB。" });
		if (error.code === "invalid_input")
			return json(res, 400, { error: error.code, message: "输入格式有误，请检查内容及长度。" });
		return json(res, 422, { error: error.code, message: "无法核实所需的输入或证据。" });
	}
	json(res, 500, { error: "unavailable", message: "工作台暂时不可用，请稍后重试。" });
}

function json(res: ServerResponse, status: number, value: unknown) {
	const payload = JSON.stringify(value);
	res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	res.end(payload);
}
