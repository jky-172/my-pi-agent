// The offline host owns its fixture registration. A browser cannot choose a file, identity or model.
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { respond } from "../agent/faux.ts";
import { scriptedModel, settings } from "../agent/model.ts";
import { freezeDemoProject, validateInput, versions } from "../analysis/snapshots.ts";
import { save } from "../analysis/store.ts";
import type { ToolPolicy } from "../analysis/task.ts";
import type { GithubRelease } from "../connectors/github-releases.ts";
import { fixtures } from "../dataset.ts";
import { evolutionTaskKind, validateEvolutionInput } from "../evolution/task.ts";
import type { Agent } from "../runtime/startup.ts";
import { type Registration, Workbench } from "../runtime/workbench.ts";
import { Subscriptions } from "../subscriptions/subscription.ts";
import { safeRead } from "../tools/project.ts";
import { AnalysisError, type ProjectScope } from "../tools/protocol.ts";
import type { Project } from "./contracts.ts";

const samples = [
	{ projectId: "project-b", name: "项目 B" },
	{ projectId: "project-a", name: "项目 A" },
	{ projectId: "barrel", name: "转导出示例" },
];
const releases = [
	{ version: "2.0.0", file: "legacy-2" },
	{ version: "1.1.0", file: "symbol" },
	{ version: "1.1.1", file: "symbol-passive" },
];

export type WorkbenchHost = ReturnType<typeof offlineHost>;

export function offlineHost(owners: readonly string[], responseDelayMs = 0) {
	const feed: GithubRelease[] = [];
	let registration: Registration;
	const model = settings("faux", "prepared", {});

	function registered(scope: ProjectScope) {
		return (
			scope.source === "offline" &&
			owners.includes(scope.ownerId) &&
			scope.packageName === "example-sdk" &&
			registration.projects.some((p) => p.projectId === scope.projectId && p.ref === scope.projectSnapshotRef)
		);
	}

	const tools: ToolPolicy & { authorize: typeof registered } = {
		authorize: registered,
		resolveModel(config, input) {
			if (config.provider !== "faux" || !registered(input))
				throw new AnalysisError("scope_denied", "model_not_authorized");
			const answer = respond(input);
			return scriptedModel(
				Array.from({ length: config.maxModelAttempts }, () => async (...args: Parameters<typeof answer>) => {
					if (responseDelayMs) await delay(responseDelayMs, undefined, { signal: args[1]?.signal });
					return answer(...args);
				}),
			);
		},
	};

	async function beforeResume({ harness, directory }: Agent) {
		const saved = await harness.snapshot(Workbench, context);
		const subscriptions = await harness.snapshot(Subscriptions, context);
		const foreign = () => new AnalysisError("scope_denied", "workbench_directory_required");
		if (!saved) {
			if (
				subscriptions?.items.length ||
				(await harness.commit(async (tx) => (await tx.scanTasks({}, 1)).items.length, context))
			)
				throw foreign();
			const projects = samples.map(({ projectId }) => ({ projectId, ref: freezeDemoProject(directory, projectId) }));
			const targets = releases.map(({ version, file }) => ({
				version,
				ref: save(directory, safeRead(fixtures, `releases/${file}.json`)),
			}));
			await harness.commit(async (tx) => {
				const workbench = await tx.doc(Workbench);
				workbench.projects = projects;
				workbench.targets = targets;
			}, context);
			registration = { projects, targets };
			return;
		}
		// Reopening never recreates a missing historical snapshot from today's fixture directory.
		registration = saved;
		for (const sub of subscriptions?.items ?? []) {
			if (!registered({ ...sub, targetVersion: "" })) throw foreign();
		}
		await harness.commit(async (tx) => {
			let page = await tx.scanTasks({}, 100);
			for (;;) {
				for (const task of page.items) {
					if (task.kind === evolutionTaskKind) {
						const { ownerId, projectId, packageName } = validateEvolutionInput(task.input).scope;
						if (!registered(scope(ownerId, projectId, packageName))) throw foreign();
						continue;
					}
					if (task.kind !== "personal.dependency-analysis") throw foreign();
					const input = validateInput(task.input);
					if (!registered(input) || (input.agent && input.agent.provider !== "faux")) throw foreign();
				}
				if (!page.next) return;
				page = await tx.scanTasks({}, 100, page.next);
			}
		}, context);
	}

	function scope(ownerId: string, projectId: string, packageName: string, targetVersion = "") {
		const project = registration.projects.find((p) => p.projectId === projectId);
		if (!project) throw new AnalysisError("scope_denied", "project_access_denied");
		return {
			ownerId,
			projectId,
			packageName,
			targetVersion,
			source: "offline" as const,
			projectSnapshotRef: project.ref,
		};
	}

	function projects(): Project[] {
		return samples.map((sample) => ({
			...sample,
			packageName: "example-sdk",
			versions: registration.targets.map((t) => t.version),
		}));
	}

	function analysis(
		ownerId: string,
		requestId: string,
		projectId: string,
		packageName: string,
		targetVersion: string,
	) {
		const target = registration.targets.find((t) => t.version === targetVersion);
		if (packageName !== "example-sdk" || !target) return;
		return {
			...scope(ownerId, projectId, packageName, targetVersion),
			...versions,
			analysisId: requestId,
			maxPages: 0 as const,
			releaseSnapshotRefs: [target.ref],
			agent: model,
		};
	}

	return {
		beforeResume,
		tools,
		projects,
		scope,
		analysis,
		feed,
		scheduler: { pollMs: 500, offlineRequest: async () => Response.json(feed) },
	};
}
