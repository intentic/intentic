import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import type { CapabilitiesStore } from "../capabilities-store.js";
import { checks } from "../invariant.js";

/* The repository's own words, made checkable: the vault sweep is "an invariant rather than a one-time conversion", and it runs at one moment. */

const fail = (message: string): never => {
    throw new Error(message);
};

const manifestOf = (entries: readonly Capability[]): CapabilitiesStore => ({
    list: async () => [...entries],
    get: async (id) => entries.find((entry) => entry.id === id),
    upsert: async () => {},
    remove: async () => false,
});

const run = async (entries: readonly Capability[]): Promise<void> => {
    const [check] = checks({ manifest: manifestOf(entries), connectors: async () => new Map() });
    await check?.run({ moment: "sweep", fail });
};

test("a properly vaulted manifest reports nothing", async () => {
    await expect(run([{ id: "linear", kind: "mcp", config: { url: "https://a/mcp", token: VAULTED } }])).resolves.toBeUndefined();
});

test("a credential sitting in the readable manifest is named by capability and field, and its value never copied into the log", async () => {
    const caught = await run([{ id: "linear", kind: "mcp", config: { url: "https://a/mcp", token: "mcp_live_token" } }]).then(
        () => "nothing",
        (error: unknown) => (error as Error).message,
    );
    expect(caught).toMatch(/1 capabilit\(ies\).*linear \(token\)/);
    expect(caught).not.toContain("mcp_live_token");
});

test("an entry with no credential fields at all is not a finding", async () => {
    await expect(run([CapabilitySchema.parse({ id: "laptop", kind: "device", config: { platform: "linux" } })])).resolves.toBeUndefined();
});
