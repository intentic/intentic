import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Config } from "../../env.config.js";
import { createCodexCatalog } from "./codex-catalog.js";

/* The ORDER the catalog is served in, and therefore the model a fresh Codex conversation starts on: `default` is the head of the list. */

const translatorConfig = { translator: { url: "http://127.0.0.1:8788", token: "local-bearer" }, openaiApiKey: "" } as unknown as Config;
const offlineConfig = { translator: { url: "", token: "" }, openaiApiKey: "" } as unknown as Config;

type Sources = Partial<Parameters<typeof createCodexCatalog>[2]>;

// No app-server in reach is the ordinary case for a test; the ids-only ladder has to stand on its own.
const catalogOf = async (config: Config, sources: Sources = {}) =>
    createCodexCatalog(config, await mkdtemp(join(tmpdir(), "codex-catalog-")), { listModels: async () => [], ...sources });
const served = async (ids: readonly string[], sources: Sources = {}) => {
    const fetchImpl = (async () => Response.json({ data: ids.map((id) => ({ id })) })) as unknown as typeof fetch;
    return (await catalogOf(translatorConfig, { fetchImpl, ...sources })).models();
};

// What the Codex CLI's own model/list publishes, trimmed to the fields the catalog reads. Ordered as Codex orders it:
// its default first.
const CODEX_PUBLISHES: Model[] = [
    { id: "gpt-6-astra", label: "GPT-6-Astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], description: "Our most capable model." },
    { id: "gpt-5.6-sol", label: "GPT-5.6-Sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] },
    { id: "gpt-5.6-luna", label: "GPT-5.6-Luna", efforts: ["low", "medium", "high", "xhigh", "max"] },
];

test.each<[string, readonly string[], Sources, readonly string[]]>([
    [
        "an alphabetical registry frontier-newest-first",
        ["gpt-5.1-codex", "gpt-5.4-mini", "gpt-5.5", "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra"],
        {},
        ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-5.1-codex", "gpt-5.4-mini"],
    ],
    [
        // A spent team seat benches the only credential that serves team-only models, and the proxy's /v1/models drops
        // them for as long as it stays spent: the whole Sol family went missing from the picker.
        "a model the plan covers while the translator has it benched, and none no plan covers",
        ["gpt-6-astra", "gpt-6-luna", "gpt-5.5"],
        { planModels: async () => ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.5", "codex-auto-review", "gpt-image-2"] },
        ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.5"],
    ],
    [
        // 2026-11-20: the translator listed GPT-6.1-Terra for two ChatGPT Free sign-ins, ChatGPT refused it on both, and
        // the picker kept offering it because the translator's /v1/models still did.
        "no model the provider refused on every credential the translator listed it for",
        ["gpt-6.1-terra", "gpt-6-chat-thinking", "gpt-6-luna", "gpt-5.6-terra"],
        { planModels: async () => ["gpt-6-luna", "gpt-5.6-terra"], refusedModels: async () => ["gpt-6.1-terra", "gpt-6-chat-thinking"] },
        ["gpt-6-luna", "gpt-5.6-terra"],
    ],
    [
        "the translator's list when the plan cannot be read",
        ["gpt-6-luna", "gpt-5.5"],
        { planModels: () => Promise.reject(new Error("management unreachable")) },
        ["gpt-6-luna", "gpt-5.5"],
    ],
])("serves %s, and starts conversations on its head", async (_what, ids, sources, expected) => {
    const catalog = await served(ids, sources);
    expect(catalog.models.map((model) => model.id)).toEqual([...expected]);
    expect(catalog.default).toBe(expected[0]!);
});

test("dresses the subscription's ids in what the runtime publishes about them: scale, name and description", async () => {
    // /v1/models says which models the subscription may drive; model/list says what each one accepts. A row the
    // runtime didn't mention still serves, on its id alone.
    const catalog = await served(["gpt-5.6-sol", "gpt-5.6-luna", "gpt-5.4-mini"], { listModels: async () => CODEX_PUBLISHES });
    expect(catalog.models).toEqual([CODEX_PUBLISHES[1]!, CODEX_PUBLISHES[2]!, { id: "gpt-5.4-mini", label: "GPT 5.4 Mini" }]);
});

test("serves the runtime's own catalog, in its own order, when no id source is configured", async () => {
    // A native ChatGPT-account sandbox has no translator and no API key: the CLI that will run the turn is the only
    // source there is, and the model it leads with is the one a fresh conversation opens on.
    const catalog = await (await catalogOf(offlineConfig, { listModels: async () => CODEX_PUBLISHES })).models();
    expect(catalog.models).toEqual(CODEX_PUBLISHES);
    expect(catalog.default).toBe("gpt-6-astra");
});

test("orders the self-healed catalog too: a turn's rejection names ids, it doesn't rank them", async () => {
    const service = await catalogOf(offlineConfig);
    await service.record(["gpt-5.4-mini", "gpt-5.6-sol"]);
    expect((await service.models()).default).toBe("gpt-5.6-sol");
});
