// One custodian database across sessions. No implicit initialization, deletion or lease expiry.
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AnalysisError } from "../tools/protocol.ts";

export type Ledger = { path: string; id: string; witness: string };

export function createLedger(path: string, witness = `${path}.witness`): Ledger {
	writeFileSync(witness, "", { flag: "wx", mode: 0o600 });
	writeFileSync(path, "", { flag: "wx", mode: 0o600 });
	const db = new DatabaseSync(path);
	const id = randomUUID();
	try {
		const record = realpathSync.native(witness);
		db.prepare("ATTACH DATABASE ? AS monitor").run(record);
		db.exec(`BEGIN IMMEDIATE;
			CREATE TABLE monitor.anchor(id TEXT PRIMARY KEY,path TEXT NOT NULL,tip TEXT NOT NULL) STRICT;
			CREATE TABLE monitor.revocations(operation TEXT NOT NULL,home TEXT NOT NULL,previous TEXT NOT NULL,blocked TEXT NOT NULL,applied INTEGER NOT NULL,PRIMARY KEY(home,operation)) STRICT;
			CREATE TABLE monitor.withdrawn(home TEXT NOT NULL,source TEXT NOT NULL,PRIMARY KEY(home,source)) STRICT;
			CREATE TABLE identity(id TEXT PRIMARY KEY, path TEXT NOT NULL,tip TEXT NOT NULL) STRICT;
			CREATE TABLE bindings(operation TEXT PRIMARY KEY, home TEXT NOT NULL, created INTEGER NOT NULL, head TEXT NOT NULL, pending INTEGER NOT NULL) STRICT;
			CREATE TABLE claims(material TEXT PRIMARY KEY, operation TEXT NOT NULL REFERENCES bindings(operation)) STRICT;
			CREATE INDEX by_operation ON claims(operation);`);
		const canonical = realpathSync.native(path);
		db.prepare("INSERT INTO identity VALUES (?,?,?)").run(id, canonical, id);
		db.prepare("INSERT INTO monitor.anchor VALUES (?,?,?)").run(id, record, id);
		db.exec("COMMIT");
		return { path: canonical, id, witness: record };
	} finally {
		db.close();
	}
}

function checkedPath(path: string, directory: string) {
	const local = relative(realpathSync.native(directory), path);
	if (
		(!isAbsolute(local) && !local.startsWith(`..${sep}`)) ||
		!lstatSync(path).isFile() ||
		realpathSync.native(path) !== path
	)
		throw new Error("invalid_location");
	return path;
}

// A different commit identifier on either side means one database has been rolled back.
// SQLite's attached rollback journals commit both files together. Neither database uses WAL.
function access<T>(ledger: Ledger, directory: string, mode: "read" | "write", work: (db: DatabaseSync) => T) {
	try {
		const { path, id, witness } = ledger;
		const db = new DatabaseSync(checkedPath(path, directory), { readOnly: mode === "read", timeout: 3000 });
		try {
			db.prepare("ATTACH DATABASE ? AS monitor").run(checkedPath(witness, directory));
			db.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
			if (
				!db
					.prepare(
						"SELECT 1 FROM identity i JOIN monitor.anchor a ON a.id=i.id AND a.tip=i.tip WHERE i.id=? AND i.path=? AND a.path=?",
					)
					.get(id, path, witness)
			)
				throw new Error("unknown_ledger");
			const result = work(db);
			if (mode === "write" && db.prepare("SELECT total_changes() AS n").get()?.n !== 0) {
				const tip = randomUUID();
				db.prepare("UPDATE identity SET tip=? WHERE id=?").run(tip, id);
				db.prepare("UPDATE monitor.anchor SET tip=? WHERE id=?").run(tip, id);
			}
			db.exec("COMMIT");
			return result;
		} finally {
			db.close();
		}
	} catch (error) {
		if (error instanceof AnalysisError) throw error;
		throw new AnalysisError("request_conflict", "ledger_unavailable");
	}
}

export function checkLedger(ledger: Ledger, directory: string, materials: readonly string[]) {
	return access(ledger, directory, "read", (db) => {
		if (db.prepare("SELECT 1 FROM monitor.revocations WHERE home=? AND applied=0").get(directory)) return "pending";
		const spent = db.prepare("SELECT 1 FROM claims WHERE material=?");
		return materials.some((key) => spent.get(key)) ? "spent" : "available";
	});
}

// The witness remains writable when the main ledger is offline. Revocation wins over reuse.
export function recordRevocation(
	ledger: Ledger,
	directory: string,
	operation: string,
	previous: string,
	blocked: string,
	sources: readonly string[],
) {
	const db = new DatabaseSync(checkedPath(ledger.witness, directory), { timeout: 3000 });
	try {
		db.exec("BEGIN IMMEDIATE");
		if (!db.prepare("SELECT 1 FROM anchor WHERE id=? AND path=?").get(ledger.id, ledger.witness))
			throw new Error("unknown_witness");
		db.prepare("INSERT OR IGNORE INTO revocations VALUES(?,?,?,?,0)").run(operation, directory, previous, blocked);
		const withdraw = db.prepare("INSERT OR IGNORE INTO withdrawn VALUES(?,?)");
		for (const source of sources) withdraw.run(directory, source);
		if (
			!db
				.prepare("SELECT 1 FROM revocations WHERE operation=? AND home=? AND previous=? AND blocked=?")
				.get(operation, directory, previous, blocked)
		)
			throw new Error("revocation_conflict");
		db.exec("COMMIT");
	} finally {
		db.close();
	}
}

// A restored session can still have a local copy of feedback withdrawn during an outage.
export function sourceAvailable(ledger: Ledger, directory: string, source: string) {
	try {
		const db = new DatabaseSync(checkedPath(ledger.witness, directory), { readOnly: true, timeout: 3000 });
		try {
			return !!db
				.prepare(
					"SELECT 1 FROM anchor WHERE id=? AND path=? AND NOT EXISTS (SELECT 1 FROM withdrawn WHERE home=? AND source=?)",
				)
				.get(ledger.id, ledger.witness, directory, source);
		} finally {
			db.close();
		}
	} catch {
		return false;
	}
}

// Host operation only. Never clear a mismatched request or return a material to the pool.
export function reconcile(ledger: Ledger, directory: string, operations: readonly string[]) {
	return access(ledger, directory, "write", (db) => {
		const queued = db.prepare(
			"SELECT previous,blocked FROM monitor.revocations WHERE home=? AND operation=? AND applied=0",
		);
		let count = 0;
		for (const operation of operations) {
			const entry = queued.get(directory, operation);
			if (!entry) continue;
			const { previous, blocked } = entry;
			if (
				!db
					.prepare("UPDATE bindings SET head=?,pending=0 WHERE operation=? AND home=? AND head=?")
					.run(blocked, operation, directory, previous).changes
			)
				throw new Error("binding_drift");
			db.prepare("UPDATE monitor.revocations SET applied=1 WHERE operation=? AND home=?").run(operation, directory);
			count++;
		}
		return count;
	});
}

function requireReconciled(db: DatabaseSync, directory: string, operation: string) {
	if (
		db
			.prepare("SELECT 1 FROM monitor.revocations WHERE home=? AND operation=? AND applied=0")
			.get(directory, operation)
	)
		throw new AnalysisError("request_conflict", "reconciliation_required");
}

// Only an interrupted lock at the original location may reclaim the original timestamp.
export function reserve(
	ledger: Ledger,
	directory: string,
	operation: string,
	materials: readonly string[],
	at: number,
) {
	return access(ledger, directory, "write", (db) => {
		requireReconciled(db, directory, operation);
		const row = db.prepare("SELECT home, created, pending, head FROM bindings WHERE operation=?").get(operation);
		if (row) {
			if (row.home !== directory || row.pending !== 1 || row.head !== "locked")
				throw new AnalysisError("request_conflict", "spent_holdout");
			const claimed = new Set(
				db
					.prepare("SELECT material FROM claims WHERE operation=?")
					.all(operation)
					.map((r) => r.material),
			);
			if (
				typeof row.created !== "number" ||
				row.created > at ||
				claimed.size !== materials.length ||
				materials.some((m) => !claimed.has(m))
			)
				throw new Error("binding_drift");
			return row.created;
		}
		db.prepare("INSERT INTO bindings VALUES (?,?,?,'locked',1)").run(operation, directory, at);
		const claim = db.prepare("INSERT OR IGNORE INTO claims VALUES (?,?)");
		for (const material of materials)
			if (!claim.run(material, operation).changes) throw new AnalysisError("request_conflict", "spent_holdout");
		return at;
	});
}

export function matches(ledger: Ledger, directory: string, operation: string, created: number, head: string) {
	return access(ledger, directory, "read", (db) => {
		requireReconciled(db, directory, operation);
		return !!db
			.prepare("SELECT 1 FROM bindings WHERE operation=? AND home=? AND created=? AND head=?")
			.get(operation, directory, created, head);
	});
}

// A stale local snapshot cannot replace a decision already observed by the custodian.
export function advance(ledger: Ledger, directory: string, operation: string, previous: string, next: string) {
	access(ledger, directory, "write", (db) => {
		requireReconciled(db, directory, operation);
		if (
			!db
				.prepare("UPDATE bindings SET head=?, pending=0 WHERE operation=? AND home=? AND head=?")
				.run(next, operation, directory, previous).changes
		)
			throw new Error("binding_drift");
	});
}
