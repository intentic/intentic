import { parseJsonOr } from "@intentic/base/json";
import { grammarSafeSchema, projectedSchema } from "./grammar-safe-schema.js";
import { grammarUnsafe } from "./grammar-subset.js";

/* A package's own tools, held to what a local model's server reads.

   The projection takes any schema into the subset (grammar-safe-schema.ts), so no tool can fail a turn. What a suite
   built on this adds is the tools themselves: each package that serves tools lists them here as its `tools/list` does,
   and a tool whose projection ever left the subset (which would put the open object in its place, every argument's
   name and type lost to the model) fails that package's own CI rather than a turn. A module of the contract's build
   and not a `.testing` one, so the extension kit's test half (@intentic/extension-api/testing) hands it to an
   extension's suite, which may not import this package's subpaths itself. */

/** A tool as `tools/list` names it: what the suites hand over, whatever else each entry carries. */
export interface ServedTool {
    readonly name: string;
    readonly inputSchema?: object | undefined;
}

// A schema as the wire carries it: a listing built in a process holds fields set to `undefined`, which JSON drops.
const carried = (tool: ServedTool) => parseJsonOr(JSON.stringify(tool.inputSchema ?? {}), undefined) ?? {};

/**
 * What is left outside the subset once each tool is listed grammar-safe: nothing, for every tool there is. A tool the
 * projection could not hold, and so answered with the open object, is named too.
 */
export const projectedOutsideSubset = (tools: readonly ServedTool[]): string[] =>
    tools.flatMap((tool) => {
        const schema = carried(tool);
        const projected = projectedSchema(schema);
        const found = grammarUnsafe(projected).map((finding) => `${tool.name} ${finding}`);
        return JSON.stringify(grammarSafeSchema(schema)) === JSON.stringify(projected)
            ? found
            : [...found, `${tool.name}: listed as the open object`];
    });
