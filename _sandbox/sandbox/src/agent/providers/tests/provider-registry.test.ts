import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../../composition.js";
import { memoryProviderRefusalStore } from "../../../usage/provider-refusals.js";
import type { LedgerRefusal } from "../../../usage/refusal-ends.js";
import type { ServiceabilityDeps } from "../../../usage/serviceability/serviceability.js";
import { servedModels } from "../provider-registry.js";

// catalogOf/refusing build a fake catalog and a ledger of refused models, for servedModels: the catalog view after
// removing the models no connected account's plan runs.
const catalogOf = (ids: readonly string[], fallback = ids[0]!): Promise<{ models: Model[]; default: string }> =>
    Promise.resolve({ models: ids.map((id) => ({ id, label: id })), default: fallback });

const lacks = (model: string, account?: string): LedgerRefusal => ({
    at: Date.now() - 1_000,
    kind: "plan",
    message: "Your current subscription does not have access to it.",
    model,
    ...(account === undefined ? {} : { account }),
});

// The real ledger holding `refusals` against the provider, beside the accounts its door lists.
const standing = (provider: string, refusals: readonly LedgerRefusal[], accounts: ServiceabilityDeps["providerAccounts"]): ServiceabilityDeps =>
    unstubbed<ServiceabilityDeps>("registry deps", {
        providerRefusals: memoryProviderRefusalStore({ [provider]: refusals }),
        providerAccounts: accounts,
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [] }) }),
    });
const connected =
    (...ids: readonly string[]): ServiceabilityDeps["providerAccounts"] =>
    async () =>
        ids.map((id) => ({ id, label: id, connectedAt: 0 }));

// Models refused with no account named, as every such refusal was filed before 2026-12-23 and a routed turn's still is.
const refusing = (...ids: readonly string[]): ServiceabilityDeps => standing("kimi", ids.map((id) => lacks(id)), connected("a", "b"));

test("a refused model comes off the catalog, a refused default moves to a survivor, and a catalog refused whole stays", async () => {
    const served = async (...refused: string[]) => {
        const { models, default: fallback } = await servedModels(refusing(...refused), "kimi", catalogOf(["kimi-k3", "kimi-k2.7-code"]));
        return [models.map((model) => model.id), fallback];
    };
    expect(await served("kimi-k2.7-code")).toEqual([["kimi-k3"], "kimi-k3"]);
    expect(await served("kimi-k3")).toEqual([["kimi-k2.7-code"], "kimi-k2.7-code"]);
    expect(await served("kimi-k3", "kimi-k2.7-code")).toEqual([["kimi-k3", "kimi-k2.7-code"], "kimi-k3"]);
});

/* 2026-12-23: a refusal of a model the plan lacks was kept under its provider and model alone, so one account on a smaller plan
   took the model off every other account of the provider for a day. Named, it is that account's. */
const OFFERED = ["composer-2.5", "claude-opus-5-5"];
const offered = async (deps: ServiceabilityDeps) => (await servedModels(deps, "cursor", catalogOf(OFFERED))).models.map((model) => model.id);

test("a model is hidden only where every connected account's plan lacks it", async () => {
    expect(await offered(standing("cursor", [lacks("claude-opus-5-5", "a")], connected("a", "b")))).toEqual(OFFERED);
    const both = [lacks("claude-opus-5-5", "a"), lacks("claude-opus-5-5", "b")];
    expect(await offered(standing("cursor", both, connected("a", "b")))).toEqual(["composer-2.5"]);
    // The refusal of an account since disconnected hides nothing from the one connected after it.
    expect(await offered(standing("cursor", both, connected("b", "c")))).toEqual(OFFERED);
    // Each account refused a model of its own leaves both offered: each runs the other's.
    expect(await offered(standing("cursor", [lacks("claude-opus-5-5", "a"), lacks("composer-2.5", "b")], connected("a", "b")))).toEqual(OFFERED);
});

test("a model named accounts were refused stays offered where no account is connected, or none can be read", async () => {
    expect(await offered(standing("cursor", [lacks("claude-opus-5-5", "a")], connected()))).toEqual(OFFERED);
    const unread = { ...standing("cursor", [lacks("claude-opus-5-5", "a")], () => Promise.reject(new Error("auth store unreadable"))), logger: pino({ level: "silent" }) };
    expect(await offered(unread)).toEqual(OFFERED);
});
