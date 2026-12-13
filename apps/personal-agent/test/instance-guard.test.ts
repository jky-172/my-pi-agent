import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { plan, runTrial } from "../scripts/guard-experiment.ts";
import { acquireGuard, InstanceBusyError } from "../src/runtime/instance-guard.ts";
import { withAgent } from "../src/runtime/startup.ts";

test(
	"Aliases share the transaction; busy never creates session.sqlite; release is idempotent",
	{ timeout: 10_000 },
	async (t) => {
		const root = mkdtempSync(join(process.cwd(), "guard-path-"));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const path = join(root, "数据 目录");
		const guard = acquireGuard(relative(process.cwd(), path));
		try {
			const alias = join(root, "alias");
			symlinkSync(path, alias, "junction");
			await assert.rejects(
				withAgent(alias, async () => assert.fail()),
				InstanceBusyError,
			);
			assert.throws(
				() => acquireGuard(path),
				(error: unknown) => {
					assert(error instanceof InstanceBusyError);
					assert(error.cause instanceof Error && "code" in error.cause && "errcode" in error.cause);
					assert.equal(error.cause.code, "ERR_SQLITE_ERROR");
					assert.equal(error.cause.errcode, 5);
					return true;
				},
			);
			assert(!existsSync(join(path, "session.sqlite")));
		} finally {
			guard.release();
			guard.release();
		}
		assert(existsSync(join(path, "owner.sqlite")));
		acquireGuard(path).release();
	},
);

test("Invalid data paths and SQLite open failures retain their original causes", { timeout: 10_000 }, async (t) => {
	const root = mkdtempSync(join(tmpdir(), "guard-errors-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const file = join(root, "file");
	writeFileSync(file, "not a directory");
	assert.throws(() => acquireGuard(file), { code: "EEXIST" });
	mkdirSync(join(root, "owner.sqlite"));
	assert.throws(
		() => acquireGuard(root),
		(error: unknown) => {
			assert(error instanceof Error && "code" in error && "errcode" in error && typeof error.errcode === "number");
			assert.equal(error.code, "ERR_SQLITE_ERROR");
			assert.equal(error.errcode & 0xff, 14);
			return true;
		},
	);
});

test(
	"A real business SQLite open failure releases the guard without running the service",
	{ timeout: 10_000 },
	async (t) => {
		const root = mkdtempSync(join(tmpdir(), "guard-storage-"));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		mkdirSync(join(root, "session.sqlite"));
		const events: string[] = [];
		await assert.rejects(
			withAgent(root, async () => assert.fail(), { observe: (event) => events.push(event) }),
			{ code: "ERR_SQLITE_ERROR" },
		);
		assert.deepEqual(events, ["guard_acquiring", "guard_acquired", "guard_released"]);
		acquireGuard(root).release();
	},
);

for (const trial of plan(3)) {
	test(`Single writer ${trial.id}`, { timeout: 100_000 }, async () => {
		await runTrial(trial);
		assert.equal(trial.status, "passed", trial.error);
	});
}
