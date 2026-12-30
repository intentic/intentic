import type { sandboxContract } from "@intentic/sandbox-contract";

type Contract = typeof sandboxContract;

/** A procedure of the contract by its group and its name; one it does not hold is a compile error. */
export type ProcedureName = { [Group in keyof Contract & string]: `${Group}.${keyof Contract[Group] & string}` }[keyof Contract & string];

// Hot pure-read and event-stream procedures whose handlers return TypeScript-checked contract shapes directly with no
// output transforms/defaults: skipping runtime Zod output validation on these avoids validating hundreds of
// AgentSummary cards and 80k+ streamed frames per 12h (~13% of daemon CPU). Input validation remains on everywhere.
export const TRUSTED_HOT_OUTPUTS = [
    "agents.list",
    "agents.archived",
    "agents.get",
    "agents.transcript",
    "system.events",
    "system.metrics",
    "system.terminals",
    "system.needsYou",
    "git.changes",
    "ports.list",
    "runs.active",
    "workspace.children",
] as const satisfies readonly ProcedureName[];

/**
 * Shallow-clones only the named procedures with `outputSchema: undefined` for OpenAPIHandler so oRPC's validateOutput
 * returns the handler's typed value/AsyncGenerator directly without mutating the shared sandboxContract schemas. A name
 * the router does not serve throws: skipped in silence, the archive's was validated on every read for as long as it was
 * written here as `agents.listArchived`.
 */
export const withTrustedOutputs = <T extends object>(router: T, names: readonly string[]): T => {
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(router));
    for (const name of names) {
        const [group = "", procedure = ""] = name.split(".");
        const domain = { ...(out[group] as Record<string, unknown> | undefined) };
        const served = domain[procedure] as { readonly "~orpc"?: Record<string, unknown> } | undefined;
        if (served?.["~orpc"] === undefined) {
            throw new Error(`trusted outputs: the router serves no ${name}`);
        }
        domain[procedure] = Object.assign(Object.create(Object.getPrototypeOf(served)), served, {
            "~orpc": { ...served["~orpc"], outputSchema: undefined },
        });
        out[group] = domain;
    }
    return out as T;
};
