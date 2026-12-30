// Keep the Flash decoding workaround separate from the host's mandatory evidence validation.
import { requireBatchLines, requireLines } from "./line-evidence.ts";
import { flashModel, glmPolicyFor, type ModelSettings } from "./model.ts";
import { requireCandidate, type VerificationVersion } from "./verification.ts";

// Verifier revisions share a numbered prompt and response schema.
export function usesLines(config: ModelSettings) {
	return (
		config.modelId === flashModel &&
		(config.flashSchema === "lines" ||
			config.flashSchema === "upstream" ||
			config.flashSchema === "semantic" ||
			config.flashSchema === "semantic-9" ||
			config.flashSchema === "semantic-10" ||
			config.flashSchema === "semantic-11" ||
			config.flashSchema === "semantic-12" ||
			config.flashSchema === "semantic-13")
	);
}

export function verifierFor(config?: ModelSettings): VerificationVersion {
	if (glmPolicyFor(config) === "baseline") return "clauses-1";
	if (config?.modelId === flashModel && config.flashSchema === "semantic-13") return "clauses-13";
	if (config?.modelId === flashModel && config.flashSchema === "semantic-12") return "clauses-12";
	if (config?.modelId === flashModel && config.flashSchema === "semantic-11") return "clauses-11";
	if (config?.modelId === flashModel && config.flashSchema === "semantic-10") return "clauses-10";
	if (config?.modelId === flashModel && config.flashSchema === "semantic-9") return "clauses-9";
	if (config?.modelId === flashModel && config.flashSchema === "semantic") return "clauses-8";
	if (config?.modelId === flashModel && config.flashSchema === "upstream") return "clauses-7";
	if (config?.modelId === flashModel && (config.flashSchema === "grounded" || config.flashSchema === "lines"))
		return "clauses-6";
	if (config?.modelId === flashModel && config.flashSchema === "facts") return "clauses-5";
	if (config?.modelId === flashModel && config.flashSchema === "early") return "clauses-4";
	if (config?.modelId === flashModel && !config.flashSchema) return "clauses-2";
	return "clauses-3";
}

export function candidatePayload(config: ModelSettings, refs?: readonly string[]) {
	if (usesLines(config)) return refs ? (payload: unknown) => requireBatchLines(payload, refs) : requireLines;
	return config.modelId === flashModel && config.glmPolicy === "optimized" && config.flashSchema
		? withoutQuotePattern
		: requireCandidate;
}

// Pi types JSON Schema keywords as unknown. This is the frozen candidate wire layout.
export function quoteField(schema: { readonly [keyword: string]: unknown }) {
	const properties = schema.properties as {
		changes: { items: { properties: { evidenceSnippet: { pattern?: string } } } };
	};
	return properties.changes.items.properties.evidenceSnippet;
}

// Change one property of the outgoing copy. parseCandidate always uses the full schema.
export function withoutQuotePattern(payload: unknown) {
	const wire = requireCandidate(payload);
	const schema = structuredClone(wire.response_format.json_schema.schema);
	delete quoteField(schema).pattern;
	return {
		...wire,
		response_format: { ...wire.response_format, json_schema: { ...wire.response_format.json_schema, schema } },
	};
}
