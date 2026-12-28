import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { providersContract } from "@intentic/sandbox-contract/contracts/providers.contract";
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

// A key is an endpoint at its vendor's own address, and the picker files it under the sign-in it is the alternative to.
// A gateway serving the same models and a local model are nobody's key.
test("names the sign-in a vendor's API key stands beside, and only for a vendor's own address", async () => {
    const { endpoints } = await client([
        { id: "anthropic", kind: "endpoint", config: { baseUrl: "https://api.anthropic.com/", protocol: "anthropic", apiKey: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" } },
        { id: "openai", kind: "endpoint", config: { baseUrl: "https://api.openai.com/v1", protocol: "openai", apiKey: "sk-proj-abcdefghijklmnopqrstuvwxyz" } },
        { id: "openrouter", kind: "endpoint", config: { baseUrl: "https://openrouter.ai/api/v1", protocol: "openai", apiKey: "sk-or-v1-abcdefghijklmnopqrstuvwxyz" } },
        { id: "qwen-local", kind: "localmodel", config: { model: "Qwen/Qwen3-8B", context: "65536" } },
    ]).list();

    expect(endpoints).toEqual([
        { id: "endpoint/anthropic", label: "anthropic", kind: "endpoint", beside: "claude" },
        { id: "endpoint/openai", label: "openai", kind: "endpoint", beside: "codex" },
        { id: "endpoint/openrouter", label: "openrouter", kind: "endpoint" },
        { id: "endpoint/qwen-local", label: "qwen-local", kind: "localmodel" },
    ]);
    // Where it runs, never what holds it.
    expect(JSON.stringify(endpoints)).not.toMatch(/sk-/);
});

// Said from the entry itself: its server may be asleep or its weights still downloading, and an editor that did not know
// would offer a chat a model that writes nothing.
test("says of weights downloaded to take decisions that they write no text", async () => {
    const { endpoints } = await client([
        { id: "d1", kind: "localmodel", config: { model: "LiquidAI/d1-2B-GGUF/d1-2B-Q4_K_M.gguf", context: "65536" } },
        { id: "qwen-local", kind: "localmodel", config: { model: "Qwen/Qwen3-8B", context: "65536" } },
    ]).list();

    expect(endpoints.map((endpoint) => endpoint.produces)).toEqual([["decisions"], undefined]);
});

// An editor offers a loop only where the daemon behind it says it runs one, so a newer editor never sends an older
// daemon a harness it would refuse.
test("advertises the loops of every provider, connected or not, its default first", async () => {
    const { loops } = await client([{ id: "goose", kind: "agent", config: { command: "goose acp", name: "Goose" } }]).list();
    expect(Object.keys(loops ?? {})).toEqual([...NATIVE_PROVIDERS, "goose"]);
    expect(loops?.["codex"]?.[0]).toBe("codex");
    expect(loops?.["goose"]).toEqual(["vendor"]);
});

// The whole reason this route names the fixed list at all: a tier that drives turns cannot read /accounts, so without
// this it sees nothing runnable and is told to connect a provider the box is already signed into.
test("names the native providers that can run, in the contract's order, and never what holds their credential", async () => {
    const ready = NATIVE_PROVIDERS.filter((_, at) => at % 2 === 0);
    const listing = await client([], ready.toReversed()).list();

    expect(listing.native).toEqual([...ready]);
    expect(JSON.stringify(listing)).not.toMatch(/account|token|email/i);
});

test("DeepSeek keys keep their own card after a rename, unrelated endpoints stay separate", async () => {
    const { endpoints, native } = await client([
        { id: "team", kind: "endpoint", config: { baseUrl: "https://api.deepseek.com/v1/", protocol: "openai", apiKey: "fixture" } },
        { id: "work", kind: "endpoint", config: { baseUrl: "https://api.deepseek.com", protocol: "openai" } },
        { id: "deepseek", kind: "endpoint", config: { baseUrl: "https://api.deepseek.com.example.org/v1", protocol: "openai" } },
    ]).list();
    expect(native).toEqual([]);
    expect(endpoints).toEqual([
        { id: "endpoint/team", label: "team", kind: "endpoint", beside: "deepseek" },
        { id: "endpoint/work", label: "work", kind: "endpoint", beside: "deepseek" },
        { id: "endpoint/deepseek", label: "deepseek", kind: "endpoint" },
    ]);
});

test("a Mistral key keeps Mistral's card on every address Mistral documents", async () => {
    const cards = ["https://api.mistral.ai/v1", "https://api.mistral.ai/", "https://api.eu.mistral.ai", "https://api.us.mistral.ai/v1/", "https://api.mistral.ai.example.org/v1"];
    const { endpoints } = await client(cards.map((baseUrl, at) => ({ id: `key-${String(at)}`, kind: "endpoint" as const, config: { baseUrl, protocol: "openai" as const } }))).list();
    expect(endpoints.map((endpoint) => endpoint.beside)).toEqual(["mistral", "mistral", "mistral", "mistral", undefined]);
});
