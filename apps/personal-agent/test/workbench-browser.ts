// Drive only a fresh headless Chromium profile over its private debugging port, as in apps/p2/test/p2/browser.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { until } from "./workbench-host.ts";

type Reply = {
	id?: number;
	result?: unknown;
	error?: { message: string };
	method?: string;
	params?: { request?: { url: string; method: string }; type?: string; entry?: { level: string; text: string } };
};

export async function browser() {
	const bin = [
		process.env.CHROMIUM_BIN,
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
		"/usr/bin/chromium",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	].find((path) => path && existsSync(path));
	assert(bin, "Set CHROMIUM_BIN to a Chromium executable");
	const profile = mkdtempSync(join(tmpdir(), "pa-browser-"));
	const child = spawn(
		bin,
		[
			"--headless=new",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-background-networking",
			"--disable-extensions",
			"--disable-sync",
			"--disable-gpu",
			"--remote-debugging-address=127.0.0.1",
			"--remote-debugging-port=0",
			`--user-data-dir=${profile}`,
			"about:blank",
		],
		{ stdio: "ignore", windowsHide: true },
	);
	const exited = once(child, "exit");
	let socket: WebSocket | undefined;
	try {
		const file = join(profile, "DevToolsActivePort");
		await until(() => existsSync(file) || child.exitCode !== null, "Chromium startup");
		assert(existsSync(file), `Chromium exited ${child.exitCode}`);
		const port = Number(readFileSync(file, "utf8").split("\n")[0]);
		const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as {
			type: string;
			webSocketDebuggerUrl: string;
		}[];
		const tab = targets.find((target) => target.type === "page");
		assert(tab);
		const ws = new WebSocket(tab.webSocketDebuggerUrl);
		socket = ws;
		await once(ws, "open");
		const pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
		const errors: string[] = [];
		const requests: string[] = [];
		let sequence = 0;
		ws.onmessage = (event) => {
			const { id, result, error, method, params } = JSON.parse(String(event.data)) as Reply;
			if (id) {
				const call = pending.get(id);
				pending.delete(id);
				if (error) call?.reject(new Error(error.message));
				else call?.resolve(result);
			}
			if (
				method === "Runtime.exceptionThrown" ||
				(method === "Runtime.consoleAPICalled" && params?.type === "error")
			)
				errors.push(method);
			if (method === "Log.entryAdded" && params?.entry?.level === "error") errors.push(params.entry.text);
			if (method === "Network.requestWillBeSent" && params?.request) {
				const url = new URL(params.request.url);
				if (url.pathname.startsWith("/api/")) requests.push(`${params.request.method} ${url.pathname}`);
			}
		};
		async function call(method: string, params: object = {}) {
			const id = ++sequence;
			const reply = Promise.withResolvers<unknown>();
			pending.set(id, reply);
			const timeout = setTimeout(() => reply.reject(new Error(`Timeout: ${method}`)), 10000);
			try {
				ws.send(JSON.stringify({ id, method, params }));
				return await reply.promise;
			} finally {
				clearTimeout(timeout);
				pending.delete(id);
			}
		}
		for (const domain of ["Page", "Network", "Runtime", "Log"]) await call(`${domain}.enable`);
		async function evaluate<T>(expression: string): Promise<T> {
			const reply = (await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })) as {
				result: { value: T };
				exceptionDetails?: { text: string };
			};
			if (reply.exceptionDetails) throw new Error(`${reply.exceptionDetails.text} · ${expression}`);
			return reply.result.value;
		}
		async function wait(expression: string) {
			try {
				await until(() => evaluate<boolean>(`Boolean(${expression})`), expression);
			} catch (error) {
				console.error(await evaluate("document.body.innerText.slice(0, 800)"), errors);
				throw error;
			}
		}
		async function visible(selector: string) {
			await wait(`document.querySelector(${JSON.stringify(selector)})?.getClientRects().length`);
		}
		async function click(selector: string) {
			await visible(selector);
			const point = await evaluate<{ x: number; y: number }>(`(() => {
				const el = document.querySelector(${JSON.stringify(selector)});
				el.scrollIntoView({block:'center'});
				const rect = el.getBoundingClientRect();
				const x = rect.x + rect.width/2, y = rect.y + rect.height/2;
				return el.contains(document.elementFromPoint(x,y)) && !el.disabled ? {x,y} : null;
			})()`);
			assert(point, `Blocked control: ${selector}`);
			await call("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
			await call("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
		}
		async function fill(selector: string, value: string) {
			await visible(selector);
			await evaluate(`(() => {const e = document.querySelector(${JSON.stringify(selector)}); e.value=${JSON.stringify(value)};
				e.dispatchEvent(new Event("input",{bubbles:true})); e.dispatchEvent(new Event("change",{bubbles:true}));})()`);
		}
		async function open(url: string) {
			const previous = await evaluate<number>("performance.timeOrigin");
			await call("Page.navigate", { url });
			await until(
				() =>
					evaluate<boolean>(`performance.timeOrigin !== ${previous} && document.readyState === "complete"`).catch(
						() => false,
					),
				"document load",
			);
		}
		return {
			errors,
			requests,
			call,
			evaluate,
			wait,
			visible,
			click,
			fill,
			open,
			async size(width: number, height: number) {
				await call("Emulation.setDeviceMetricsOverride", {
					width,
					height,
					mobile: width < 700,
					deviceScaleFactor: 1,
				});
			},
			async screenshot(path: string) {
				await evaluate(
					"new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
				);
				const { data } = (await call("Page.captureScreenshot", { format: "png" })) as { data: string };
				writeFileSync(path, Buffer.from(data, "base64"), { flag: "wx" });
			},
			async close() {
				try {
					await call("Browser.close");
				} finally {
					await cleanup();
				}
			},
		};
	} catch (error) {
		await cleanup();
		throw error;
	}

	async function cleanup() {
		socket?.close();
		const timer = setTimeout(() => child.kill(), 4500);
		await exited;
		clearTimeout(timer);
		rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
	}
}
