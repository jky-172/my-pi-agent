// One live writer per local data directory. The file is permanent, the transaction is not.
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export class InstanceBusyError extends Error {}

const SQLITE_BUSY = 5;

export function acquireGuard(path: string) {
	const absolute = resolve(path);
	mkdirSync(absolute, { recursive: true });
	const directory = realpathSync.native(absolute);
	const owner = new DatabaseSync(join(directory, "owner.sqlite"), { timeout: 0 });
	try {
		owner.exec("BEGIN IMMEDIATE");
	} catch (error) {
		owner.close();
		// node:sqlite reports an extended SQLite result code. The low byte is the primary code.
		if (
			error instanceof Error &&
			"code" in error &&
			error.code === "ERR_SQLITE_ERROR" &&
			"errcode" in error &&
			typeof error.errcode === "number" &&
			(error.errcode & 0xff) === SQLITE_BUSY
		) {
			throw new InstanceBusyError(`已有 Personal Agent 实例占用数据目录 ${directory} (SQLITE_BUSY)`, {
				cause: error,
			});
		}
		throw error;
	}
	return {
		directory,
		release() {
			if (!owner.isOpen) return;
			try {
				owner.exec("ROLLBACK");
			} finally {
				owner.close();
			}
		},
	};
}
