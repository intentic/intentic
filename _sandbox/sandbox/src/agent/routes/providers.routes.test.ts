import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { providersContract } from "@intentic/sandbox-contract/contracts/providers.contract";
import { TRIAL_ENDPOINT_ID, TRIAL_LABEL } from "@intentic/sandbox-contract/models/agent-catalog";
import type { ProvidersRoutesDeps } from "./providers.routes.js";
import { routesClient } from "../../harness/route-client.testing.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import { createProvidersRoutes } from "./providers.routes.js";

/* What a chat may be addressed to here, from the tier that drives turns but may not read /capabilities. */

// Readiness as the daemon reports it, from the ids a case names as connected.
const readiness = (ready: readonly NativeProvider[]): Record<NativeProvider, boolean> =>
    Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, ready.includes(provider)])) as Record<NativeProvider, boolean>;

const client = (capabilities: Capability[], ready: readonly NativeProvider[] = []) =>
    routesClient(
        providersContract,
        createProvidersRoutes({
            capabilities: memoryCapabilitiesStore(capabilities),
            providerReadiness: async () => readiness(ready),
        } as ProvidersRoutesDeps),
    );

test("names the ACP agents and endpoints, and nothing else the box connects to", async () => {
    const providers = client([
        { id: "goose", kind: "agent", config: { command: "goose acp", name: "Goose" } },
        { id: "codebuddy", kind: "agent", config: { command: "codebuddy acp" } },
        { id: "together", kind: "endpoint", config: { baseUrl: "https://api.together.xyz/v1", protocol: "openai" } },
        { id: "qwen-local", kind: "localmodel", config: { model: "Qwen/Qwen3-8B", context: "65536" } },
        // The rows this read exists to leave out: a chat can't be addressed to them, and naming them here would hand
        // the connector inventory to a tier that cannot read it.
        { id: "github", kind: "cli", config: { provider: "github" } },
        CapabilitySchema.parse({ id: "laptop", kind: "device", config: { platform: "linux" } }),
    ]);

    expect(await providers.list()).toMatchObject({
        // Nothing named a native credential in this case, so the fixed list contributes nothing runnable.
        native: [],
        // An agent's label is its own name where it declared one, its id otherwise.
        agents: [
            { id: "goose", label: "Goose" },
            { id: "codebuddy", label: "codebuddy" },
        ],
        // Weights the box runs itself and a server it was pointed at both mint `endpoint/<id>`; only `kind` tells them
        // apart afterwards.
        endpoints: [
            { id: "endpoint/together", label: "together", kind: "endpoint" },
            { id: "endpoint/qwen-local", label: "qwen-local", kind: "localmodel" },
        ],
    });
});

test("the trial is the one endpoint the user did not name, so it carries the shared label", async () => {
    const providers = client([{ id: TRIAL_ENDPOINT_ID, kind: "endpoint", config: { baseUrl: "https://trial.intentic.dev/v1", protocol: "openai" } }]);
    expect((await providers.list()).endpoints).toEqual([{ id: `endpoint/${TRIAL_ENDPOINT_ID}`, label: TRIAL_LABEL, kind: "endpoint" }]);
});

// A key is an endpoint at its vendor's own address, and the picker files it under the sign-in it is the alternative to.
// A gateway serving the same models, the trial reading a vendor's surface, and a local model are nobody's key.
test("names the sign-in a vendor's API key stands beside, and only for a vendor's own address", async () => {
    const { endpoints } = await client([
        { id: "anthropic", kind: "endpoint", config: { baseUrl: "https://api.anthropic.com/", protocol: "anthropic", apiKey: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" } },
        { id: "openai", kind: "endpoint", config: { baseUrl: "https://api.openai.com/v1", protocol: "openai", apiKey: "sk-proj-abcdefghijklmnopqrstuvwxyz" } },
        { id: "openrouter", kind: "endpoint", config: { baseUrl: "https://openrouter.ai/api/v1", protocol: "openai", apiKey: "sk-or-v1-abcdefghijklmnopqrstuvwxyz" } },
        { id: TRIAL_ENDPOINT_ID, kind: "endpoint", config: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", protocol: "openai" } },
        { id: "qwen-local", kind: "localmodel", config: { model: "Qwen/Qwen3-8B", context: "65536" } },
    ]).list();

    expect(endpoints).toEqual([
        { id: "endpoint/anthropic", label: "anthropic", kind: "endpoint", beside: "claude" },
        { id: "endpoint/openai", label: "openai", kind: "endpoint", beside: "codex" },
        { id: "endpoint/openrouter", label: "openrouter", kind: "endpoint" },
        { id: `endpoint/${TRIAL_ENDPOINT_ID}`, label: TRIAL_LABEL, kind: "endpoint" },
        { id: "endpoint/qwen-local", label: "qwen-local", kind: "localmodel" },
    ]);
    // Where it runs, never what holds it.
    expect(JSON.stringify(endpoints)).not.toMatch(/sk-/);
});

test("a box that adds no provider of its own answers empty, which is an answer", async () => {
    expect(await client([]).list()).toMatchObject({ native: [], agents: [], endpoints: [] });
});

// An editor offers a loop only where the daemon behind it says it runs one, so a newer editor never sends an older
// daemon a harness it would refuse.
test("advertises the loops each provider runs on here, its default first", async () => {
    const { loops } = await client([
        { id: "goose", kind: "agent", config: { command: "goose acp", name: "Goose" } },
        { id: "together", kind: "endpoint", config: { baseUrl: "https://api.together.xyz/v1", protocol: "openai" } },
    ]).list();

    // Every native provider, connected or not: the picker offers unconnected ones too.
    expect(Object.keys(loops ?? {})).toEqual([...NATIVE_PROVIDERS, "goose", "endpoint/together"]);
    expect(loops?.["codex"]).toEqual(["codex", "claude-code", "opencode"]);
    expect(loops?.["grok"]).toEqual(["opencode", "claude-code", "codex", "vendor"]);
    expect(loops?.["meta"]).toEqual(["muse", "claude-code"]);
    expect(loops?.["claude"]).toEqual(["claude-code"]);
    expect(loops?.["goose"]).toEqual(["vendor"]);
    expect(loops?.["endpoint/together"]).toEqual(["claude-code", "codex", "opencode", "pi", "muse"]);
});

// The whole reason this route names the fixed list at all: a tier that drives turns cannot read /accounts, so without
// this it sees nothing runnable and is told to connect a provider the box is already signed into.
test("names the native providers that can run, in the contract's order, and never what holds their credential", async () => {
    const ready = NATIVE_PROVIDERS.filter((_, at) => at % 2 === 0);
    const listing = await client([], ready.toReversed()).list();

    expect(listing.native).toEqual([...ready]);
    expect(JSON.stringify(listing)).not.toMatch(/account|token|email/i);
});
