import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { type GrokCatalogDeps, grokModels } from "./grok-catalog.js";

const listOf = (id: string) => ({ models: async () => ({ models: [{ id, label: id }], default: id }) });
const OPENCODE: OauthAccount = { id: "xai", label: "Grok", connectedAt: 0 };
const GROK_BUILD: OauthAccount = { id: "cli-1", label: "Grok Build", connectedAt: 0, variant: "grok-build" };

const depsOf = (accounts: readonly OauthAccount[], subscriptions: number): GrokCatalogDeps => ({
    providerAccounts: async () => accounts,
    // SAFETY: the rule counts the subscriptions and reads nothing else of them.
    cliProxy: { accounts: async () => ({ codex: [], gemini: [], kimi: [], grok: Array.from({ length: subscriptions }, () => ({ name: "a.json" })) }) as never },
    openCode: unstubbed<Services["openCode"]>("openCode", { xaiModels: listOf("from-opencode").models }),
    grokBuild: { models: { ...listOf("from-grok-build"), withModels: async (rows) => rows, forget: () => {} } },
    grokRouted: listOf("from-the-translator"),
});

test("the list is the one of the loop a turn runs on, whichever sign-in that is", async () => {
    expect((await grokModels(depsOf([OPENCODE, GROK_BUILD], 1))).default).toBe("from-opencode");
    expect((await grokModels(depsOf([GROK_BUILD], 1))).default).toBe("from-grok-build");
    expect((await grokModels(depsOf([], 1))).default).toBe("from-the-translator");
    // Nothing signed in: OpenCode's own floor, for the picker to show what connecting gives.
    expect((await grokModels(depsOf([], 0))).default).toBe("from-opencode");
});
