import type { Model, OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { createRoutedGrokCatalog, type GrokCatalogDeps, grokModels } from "./grok-catalog.js";

const listOf = (id: string) => ({ models: async () => ({ models: [{ id, label: id }], default: id }) });
const OPENCODE: OauthAccount = { id: "xai", label: "Grok", connectedAt: 0 };
const GROK_BUILD: OauthAccount = { id: "cli-1", label: "Grok Build", connectedAt: 0, variant: "grok-build" };

const depsOf = (accounts: readonly OauthAccount[], subscriptions: number): GrokCatalogDeps => ({
    providerAccounts: async () => accounts,
    // SAFETY: the rule counts the subscriptions and reads nothing else of them.
    cliProxy: { accounts: async () => ({ codex: [], gemini: [], kimi: [], grok: Array.from({ length: subscriptions }, () => ({ name: "a.json" })) }) as never },
    openCode: unstubbed<Services["openCode"]>("openCode", { xaiModels: listOf("from-opencode").models }),
    grokBuild: { models: { ...listOf("from-grok-build"), forget: () => {} } },
    grokRouted: listOf("from-the-translator"),
});

test("the list is the one of the loop a turn runs on, whichever sign-in that is", async () => {
    expect((await grokModels(depsOf([OPENCODE, GROK_BUILD], 1))).default).toBe("from-opencode");
    expect((await grokModels(depsOf([GROK_BUILD], 1))).default).toBe("from-grok-build");
    expect((await grokModels(depsOf([], 1))).default).toBe("from-the-translator");
    // Nothing signed in: OpenCode's own floor, for the picker to show what connecting gives.
    expect((await grokModels(depsOf([], 0))).default).toBe("from-opencode");
});

// As CLIProxyAPI 8.1.35 lists xAI, media models among them.
const LISTED: readonly Model[] = [
    { id: "grok-4.20-0309-reasoning", label: "Grok 4.20 Reasoning" },
    { id: "grok-4.7", label: "Grok 4.7", efforts: ["low", "high"] },
    { id: "grok-4.6", label: "Grok 4.6" },
    { id: "grok-imagine-image", label: "Grok Imagine Image" },
    { id: "grok-build-0.1", label: "Grok Build 0.1" },
];

test("the translator's list opens on xAI's newest model, less its media models and what the plan refused", async () => {
    const catalog = await createRoutedGrokCatalog({ models: async () => [...LISTED], refusedModels: async () => ["grok-build-0.1"] }).models();
    expect(catalog.models.map((model) => model.id)).toEqual(["grok-4.7", "grok-4.6", "grok-4.20-0309-reasoning"]);
    expect(catalog.default).toBe("grok-4.7");
    expect(catalog.models[0]?.efforts).toEqual(["low", "high"]);
});

test("a translator still booting answers a floor of models xAI still serves, and is asked again", async () => {
    const models = jest.fn<() => Promise<Model[]>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([...LISTED]);
    const catalog = createRoutedGrokCatalog({ models, refusedModels: async () => [] });
    expect((await catalog.models()).default).toBe("grok-4.7");
    expect((await catalog.models()).models.map((model) => model.id)).toContain("grok-build-0.1");
});
