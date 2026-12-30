// Fetch only the two registered version pairs. Reopen against each root lock before analysis.
import { join } from "node:path";
import { base, publish } from "../inputs.ts";
import { collectArtifact, openArtifact } from "../registry.ts";

for (const [name, version] of [
	["uuid", "9.0.1"],
	["uuid", "11.1.0"],
	["semver", "7.3.8"],
	["semver", "7.4.0"],
]) {
	const artifact = await collectArtifact(name, version, fetch);
	openArtifact(artifact, name, version);
	publish(join(base, "week-3/evidence/packages"), `${name}-${version}.json`, artifact);
	console.log(name, version, artifact.sha256);
}
