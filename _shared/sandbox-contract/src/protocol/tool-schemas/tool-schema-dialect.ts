import { isEndpointProvider } from "../../models/agent-catalog.js";
import type { AgentProvider } from "../../schemas/agent.js";
import { grammarSafeListing } from "./grammar-safe-schema.js";
import type { Json } from "./json.js";

/* WHICH JSON SCHEMA A TURN'S TOOLS ARE WRITTEN IN.

   Every MCP server publishes its tools' input schemas in whatever JSON Schema its author's library writes. A hosted
   model's API reads all of it. A local model's server (llama.cpp, and Ollama, LM Studio and the sandbox's own
   llama-server on top of it) turns each schema into a grammar and reads a subset, and one schema outside it fails the
   request for the turn's whole tool set (grammar-subset.ts). So a turn has a dialect, decided once from what it runs
   on, and every `tools/list` the daemon answers for that turn is written in it:
   - "as-is": the schema as the server published it.
   - "grammar-safe": its projection into the subset every llama.cpp generation reads (grammar-safe-schema.ts). */
export type ToolSchemaDialect = "as-is" | "grammar-safe";

/**
 * THE SEAM: the dialect of a turn's tools. The turn's harness profile decides where it has one (its `schemaDialect`,
 * models/harness/harness-profile.ts: standard and lean are grammar-safe, strong as published), so an owner who sets an
 * endpoint's model to Full gets schemas as published. Without a profile, an endpoint the owner configured is where a
 * local model's server stands, so its turns are grammar-safe and every other provider's are as published.
 */
export const toolSchemaDialectOf = (provider: AgentProvider, profileDialect?: ToolSchemaDialect): ToolSchemaDialect =>
    profileDialect ?? (isEndpointProvider(provider) ? "grammar-safe" : "as-is");

/** A `tools/list` result in a dialect: the same value for "as-is", so a turn that takes schemas as published pays nothing. */
export const listingIn = (dialect: ToolSchemaDialect | undefined, result: Json): Json =>
    dialect === "grammar-safe" ? grammarSafeListing(result) : result;
