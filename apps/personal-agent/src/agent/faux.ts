// Scripted requests for the public CLI and browser samples. The host still verifies every candidate.
import {
	fauxAssistantMessage as answer,
	fauxToolCall as call,
	contentText,
	type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import type { AnalysisInput } from "../analysis/snapshots.ts";

// A repeatable transport for the CLI demo. Only the host evaluates the actual import and decides impact.
export function respond({ packageName, targetVersion }: AnalysisInput): FauxResponseFactory {
	return ({ messages }) => {
		const user = messages.find((m) => m.role === "user");
		const text = user ? contentText(user.content) : "";
		const tool = (name: string, args: Record<string, string>) => answer(call(name, args), { stopReason: "toolUse" });
		if (!text.includes('"lock":')) return tool("read_dependency", { packageName });
		if (!text.includes('"releases":')) return tool("fetch_release_range", { packageName, targetVersion });
		if (packageName === "yaml") return answer('{"reviewed":["r1"],"changes":[],"locations":[]}');
		const legacy = targetVersion === "2.0.0";
		const passive = targetVersion === "1.1.1";
		const path = legacy ? "example-sdk/legacy" : null;
		if (text.includes('"queries":[]'))
			return tool("find_symbol_usage", { packageName, exportName: "parse", ...(path && { importPath: path }) });
		const evidenceSnippet = legacy
			? "Removed `parse` from `example-sdk/legacy`."
			: passive
				? "The `parse` function has been removed."
				: "Removed `parse`.";
		return answer(
			JSON.stringify({
				reviewed: ["r1"],
				changes: [
					{
						releaseId: legacy ? 200 : passive ? 111 : 110,
						evidenceRef: "r1",
						changeType: "removal",
						exportName: "parse",
						importPath: path,
						evidenceSnippet,
					},
				],
				locations: [],
			}),
		);
	};
}
