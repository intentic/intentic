import { sandboxContract } from "@intentic/sandbox-contract";
import { AgentsArchiveSchema } from "@intentic/sandbox-contract/schemas/agents-list";
import { TRUSTED_HOT_OUTPUTS, withTrustedOutputs } from "./trusted-outputs.js";

const schemaOf = (procedure: unknown): unknown => (procedure as { readonly "~orpc": { readonly outputSchema?: unknown } })["~orpc"].outputSchema;

test("every named procedure is one the contract holds, its answers sent unchecked, and the contract's own left as it is", () => {
    const trusted = withTrustedOutputs(sandboxContract, TRUSTED_HOT_OUTPUTS);
    expect([schemaOf(trusted.agents.archived), schemaOf(trusted.agents.list)]).toEqual([undefined, undefined]);
    expect(schemaOf(trusted.agents.search)).toBe(schemaOf(sandboxContract.agents.search));
    expect(schemaOf(sandboxContract.agents.archived)).toBe(AgentsArchiveSchema);
});

// It was skipped in silence under this very name, and every archived card was checked on every read.
test("a name no procedure has stops the app from being built", () => {
    for (const name of ["agents.listArchived", "nobody.list", "agents"]) {
        expect(() => withTrustedOutputs(sandboxContract, [name])).toThrow(name);
    }
});
