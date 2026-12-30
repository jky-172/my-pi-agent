// Append one gzip member per prediction. Only the flushed prefix in the checkpoint is settled.
import assert from "node:assert/strict";
import { createHash, hash, randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
	fstatSync,
	fsyncSync,
	ftruncateSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	renameSync,
	rmdirSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Observation } from "../policy.ts";
import { probe } from "./measure.ts";

export type Session = {
	arm: number;
	start: number;
	count: number;
	isolation: typeof probe;
	peakKiB: number;
	cpuUs: number;
	wallMs: number;
	samples: number;
	runtimeBytes: number;
	workerBytes: number;
	peak: { hostKiB: number; linuxKiB: number; totalKiB: number };
};

type State = {
	manifest: string;
	started: number;
	resumed: boolean;
	resumedWallMs?: number;
	lengths: number[];
	sha256: string;
	sessions: Session[];
};

export function lock(dir: string) {
	const path = join(dir, ".writer");
	// Publish before scanning. A stale owner's name can never refer to a newer writer.
	const name = `${process.pid}-${randomUUID()}`;
	const claim = join(path, name);
	mkdirSync(claim, { recursive: true, mode: 0o700 });
	function release() {
		rmdirSync(claim);
		try {
			rmdirSync(path);
		} catch (error) {
			// Another contender may still be present or have removed the empty directory.
			if (!(error instanceof Error && "code" in error && (error.code === "ENOTEMPTY" || error.code === "ENOENT")))
				throw error;
		}
	}
	try {
		for (const other of readdirSync(path)) {
			if (other === name) continue;
			const match = /^([1-9]\d*)-[a-f0-9-]{36}$/.exec(other);
			assert(match && Number.isSafeInteger(Number(match[1])), "invalid_writer");
			try {
				process.kill(Number(match[1]), 0);
				assert.fail("active_writer");
			} catch (error) {
				if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
			}
			try {
				rmdirSync(join(path, other));
			} catch (error) {
				if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
			}
		}
		return release;
	} catch (error) {
		release();
		throw error;
	}
}

export function writer(dir: string, manifest: string) {
	assert(!existsSync(join(dir, "seal.json")), "already_sealed");
	const progress = join(dir, "progress.json");
	const temp = join(dir, "progress.tmp");
	const resume = existsSync(progress);
	const state: State = resume
		? JSON.parse(readFileSync(progress, "utf8"))
		: {
				manifest,
				started: Date.now(),
				resumed: false,
				lengths: [],
				sha256: hash("sha256", ""),
				sessions: [],
			};
	assert.equal(state.manifest, manifest, "manifest_drift");
	const path = join(dir, "predictions.gz");
	function checkpoint() {
		writeFileSync(temp, JSON.stringify(state), { flush: true });
		publish(temp, progress);
	}
	if (!resume) {
		assert(!existsSync(path), "orphan_predictions");
		checkpoint();
	}
	if (existsSync(path)) assert(lstatSync(path).isFile(), "not_regular");
	const fd = openSync(path, existsSync(path) ? "r+" : "wx+");
	try {
		const { digest, size } = verifyPrefix(fd, state);
		if (resume) {
			// A whole-file digest cannot detect a shifted boundary between two gzip members.
			let position = 0;
			for (const length of state.lengths) {
				readRow(fd, position, length);
				position += length;
			}
			state.resumed = true;
		}
		// An interrupted append has no checkpoint and cannot have been acknowledged.
		if (size < fstatSync(fd).size) ftruncateSync(fd, size);
		let offset = size;
		return {
			state,
			append(row: Observation, settlement?: Session) {
				const chunk = gzipSync(JSON.stringify(row));
				assert.equal(writeSync(fd, chunk, 0, chunk.length, offset), chunk.length);
				fsyncSync(fd);
				state.lengths.push(chunk.length);
				state.sha256 = digest.update(chunk).copy().digest("hex");
				offset += chunk.length;
				// A last row cannot be resumed separately from its process exit and usage.
				if (settlement) state.sessions.push(settlement);
				checkpoint();
			},
			seal(arms: number, count: number, limit: number) {
				if (state.resumed) state.resumedWallMs = Date.now() - state.started;
				validate(state, arms, count, limit);
				assert.equal(verifyPrefix(fd, state).size, fstatSync(fd).size, "extra_predictions");
				checkpoint();
				publish(progress, join(dir, "seal.json"));
				return hash("sha256", readFileSync(join(dir, "seal.json")));
			},
			close: () => closeSync(fd),
		};
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}

// A concurrent Windows reader can hold a file without FILE_SHARE_DELETE for a few milliseconds.
function publish(source: string, target: string) {
	for (let attempt = 0; ; attempt++) {
		try {
			renameSync(source, target);
			return;
		} catch (error) {
			if (
				process.platform !== "win32" ||
				attempt >= 5 ||
				!error ||
				typeof error !== "object" ||
				!("code" in error) ||
				(error.code !== "EPERM" && error.code !== "EBUSY")
			)
				throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
		}
	}
}

function verifyPrefix(fd: number, state: State) {
	const digest = createHash("sha256");
	const buffer = Buffer.allocUnsafe(65536);
	const size = state.lengths.reduce((n, length) => {
		assert(Number.isSafeInteger(length) && length > 0 && length <= 4 * 1024 * 1024, "invalid_length");
		return n + length;
	}, 0);
	let offset = 0;
	while (offset < size) {
		const n = readSync(fd, buffer, 0, Math.min(size - offset, buffer.length), offset);
		assert(n, "incomplete_predictions");
		digest.update(buffer.subarray(0, n));
		offset += n;
	}
	assert.equal(digest.copy().digest("hex"), state.sha256, "prediction_drift");
	return { digest, size };
}

function validate(state: State, arms: number, count: number, limit: number) {
	assert.equal(state.lengths.length, arms * count, "missing_receipts");
	assert.equal(state.sessions.length, arms, "unsettled_session");
	let wallMs = 0;
	for (const [i, session] of state.sessions.entries()) {
		assert.equal(session.arm, i, "session_order");
		assert.deepEqual(session.isolation, probe, "missing_probe");
		assert(session.start >= 0 && session.count > 0 && session.start + session.count === count, "session_count");
		assert(session.start === 0 || state.resumed, "missing_interruption");
		assert(session.runtimeBytes > 0 && session.workerBytes > 0, "missing_disk_samples");
		assert(session.wallMs > 0 && session.cpuUs > 0 && session.peakKiB > 0 && session.samples > 0, "invalid_usage");
		assert(session.peak.totalKiB === session.peak.hostKiB + session.peak.linuxKiB, "invalid_peak");
		wallMs += session.wallMs;
	}
	assert(wallMs <= limit, "budget_exceeded");
	if (state.resumed) {
		// Settled sessions exclude the interrupted worker and the time spent offline.
		const elapsed = state.resumedWallMs;
		assert(
			elapsed !== undefined && Number.isSafeInteger(elapsed) && elapsed >= 0 && elapsed <= limit,
			"budget_exceeded",
		);
	}
}

function readRow(fd: number, offset: number, length: number): Observation {
	const bytes = Buffer.allocUnsafe(length);
	assert.equal(readSync(fd, bytes, 0, length, offset), length);
	return JSON.parse(gunzipSync(bytes, { maxOutputLength: 4 * 1024 * 1024 }).toString("utf8"));
}

export function reader(dir: string, pin: string, manifest: string, arms: number, count: number, limit: number) {
	const seal = readFileSync(join(dir, "seal.json"));
	assert.equal(hash("sha256", seal), pin, "seal_drift");
	const state: State = JSON.parse(seal.toString("utf8"));
	assert.equal(state.manifest, manifest, "manifest_drift");
	validate(state, arms, count, limit);
	const path = join(dir, "predictions.gz");
	assert(lstatSync(path).isFile());
	const fd = openSync(path, "r");
	try {
		const { size } = verifyPrefix(fd, state);
		assert.equal(fstatSync(fd).size, size, "extra_predictions");
		const offsets = [0];
		for (const length of state.lengths) offsets.push(offsets[offsets.length - 1] + length);
		return {
			sessions: state.sessions,
			resumed: state.resumed,
			resumedWallMs: state.resumedWallMs,
			read(arm: number, index: number): Observation {
				assert(arm >= 0 && arm < arms && index >= 0 && index < count, "unplanned_read");
				const i = arm * count + index;
				return readRow(fd, offsets[i], state.lengths[i]);
			},
			close: () => closeSync(fd),
		};
	} catch (error) {
		closeSync(fd);
		throw error;
	}
}
