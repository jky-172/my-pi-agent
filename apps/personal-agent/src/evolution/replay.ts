// Compare single-action candidates on authorized snapshots. Counts describe coverage, never correctness.
import { readNotes } from "../agent/context.ts";
import { type Client, distinctSites, rank, scanClient } from "../analysis/call-index.ts";
import type { Original } from "../feedback/feedback.ts";
import { readProject } from "../tools/project.ts";
import { AnalysisError } from "../tools/protocol.ts";
import type { Observation } from "./contracts.ts";
import { fixedOrder } from "./policy.ts";
import type { Decision, Signal } from "./registry.ts";
import { commonCalls, reorder } from "./static.ts";

export function comparePersonal(directory: string, signals: Signal[], originals: Original[]): Decision {
	try {
		const cases = originals.map((original, i) => {
			const item = scanOriginal(directory, original);
			if (!item) return undefined;
			const { pool, bodies, scan } = item;
			const applicable: Observation["action"][] = [];
			if (pool.some((site) => site.kind === "call") && bodies.some((body) => body.trim()))
				applicable.push("releaseOrder");
			if (signals[i].gap === "require" && scan.gaps.includes("require")) applicable.push("commonJsCalls");
			return { ...item, applicable, feedback: signals[i].feedbackType };
		});
		const complete = cases.filter((row) => row !== undefined);
		if (complete.length !== cases.length) return { kind: "skipped", reason: "incomplete_snapshot" };
		const eligible = complete.filter((row) => row.feedback !== "false_positive").flatMap((row) => row.applicable);
		const trials: Observation[] = [];
		for (const action of fixedOrder(eligible)) {
			// Format transitions need both package versions, absent from this report format.
			if (action === "formatRisk") continue;
			const trial: Observation = { action, replayed: 0, supporting: 0, opposing: 0, addedCalls: 0, reordered: 0 };
			for (const { name, client, pool, bodies, applicable, feedback } of complete) {
				if (!applicable.includes(action)) continue;
				trial.replayed++;
				if (feedback === "false_positive") trial.opposing++;
				else trial.supporting++;
				if (action === "commonJsCalls") {
					trial.addedCalls += commonCalls(name, client).calls.length;
				} else {
					const ranked = releaseOrder(pool, bodies);
					const base = distinctSites(pool).slice(0, 3);
					if (
						distinctSites(ranked)
							.slice(0, 3)
							.some((site, i) => site.id !== base[i]?.id)
					)
						trial.reordered++;
				}
			}
			trials.push(trial);
		}
		return trials.length
			? { kind: "blocked", trials, reason: "no_independent_labels" }
			: { kind: "skipped", reason: "no_applicable_action" };
	} catch (error) {
		if (error instanceof AnalysisError) return { kind: "skipped", reason: "replay_missing" };
		if (error instanceof RangeError || error instanceof SyntaxError)
			return { kind: "skipped", reason: "incomplete_snapshot" };
		throw error;
	}
}

function scanOriginal(directory: string, { input, record }: Original) {
	const project = readProject(directory, input);
	const range = record.evidence.find((row) => row.kind === "load_releases")?.value;
	if (!range || project.gaps.length || project.filesSkipped || !project.files.length) return undefined;
	const client = {
		snapshot: input.projectSnapshotRef,
		files: project.files,
		gaps: project.gaps,
		manifest: project.manifest,
	};
	const scan = scanClient(input.packageName, client);
	if (scan.gaps.some((gap) => gap.startsWith("syntax:"))) return undefined;
	// Reports contain no frozen package pair. Use source order only, without inventing API deltas.
	const pool = rank(scan, []).ranked;
	const bodies = readNotes(directory, range).map((note) => note.release.rawBody ?? "");
	return { client, pool, scan, bodies, name: input.packageName };
}

function releaseOrder(pool: ReturnType<typeof rank>["ranked"], bodies: string[]) {
	const { ids } = reorder({ pool, bodies });
	const byId = new Map(pool.map((site) => [site.id, site]));
	const ranked = ids.map((id) => {
		const site = byId.get(id);
		if (!site) throw new Error("unknown_ranked_site");
		return site;
	});
	return ranked;
}

// A separate report supplies only frozen inputs. Its feedback type never determines either arm.
export function shadowPair(directory: string, original: Original, action: Observation["action"]) {
	const item = scanOriginal(directory, original);
	if (!item) throw new AnalysisError("invalid_input", "incomplete_shadow_snapshot");
	const { pool } = item;
	const candidate = reportRanking(item, action);
	const base = distinctSites(pool).slice(0, 3);
	const next = distinctSites(candidate).slice(0, 3);
	return {
		baselineCalls: pool.filter((site) => site.kind === "call").length,
		candidateCalls: candidate.filter((site) => site.kind === "call").length,
		top3Changed: base.length !== next.length || next.some((site, i) => site.id !== base[i]?.id),
		modelRequests: 0,
		externalRuns: 0,
		microCny: 0,
	} as const;
}

// Reports have no frozen package pair. Keep their ordering separate from package-aware trials.
export function reportRanking(
	{
		pool,
		scan,
		name,
		client,
		bodies,
	}: {
		pool: ReturnType<typeof rank>["ranked"];
		scan: ReturnType<typeof scanClient>;
		name: string;
		client: Client;
		bodies: string[];
	},
	action: Observation["action"],
) {
	if (action === "commonJsCalls" && scan.gaps.includes("require")) {
		const { calls } = commonCalls(name, client);
		return rank({ ...scan, locations: [...scan.locations, ...calls] }, []).ranked;
	}
	if (action === "releaseOrder" && pool.length) return releaseOrder(pool, bodies);
	return pool;
}
