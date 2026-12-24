import { compareUnrankedModelIds } from "@intentic/sandbox-contract/models/model-order";
import { MINTED_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { seedModelsOf } from "../../../runtimes/minted/minted-provider.js";
import { recordingLogger } from "../../../harness/route-fakes.testing.js";
import { memoryProviderRefusalStore } from "../../../usage/provider-refusals.js";
import type { LedgerRefusal } from "../../../usage/refusal-ends.js";
import type { ServiceabilityDeps } from "../../../usage/serviceability/serviceability.js";
import { createCatalogChangeLog, servedModels } from "../provider-registry.js";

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

test("a refused model comes off the catalog it was refused from", async () => {
    const served = await servedModels(refusing("kimi-k2.7-code-highspeed"), "kimi", catalogOf(["kimi-k3", "kimi-k2.7-code-highspeed"]));
    expect(served.models.map((model) => model.id)).toEqual(["kimi-k3"]);
});

test("a refused default moves to the first model that survives", async () => {
    const served = await servedModels(refusing("kimi-k3"), "kimi", catalogOf(["kimi-k3", "kimi-k2.7-code"]));
    expect(served.default).toBe("kimi-k2.7-code");
});

test("a provider whose every model is refused keeps its catalog whole", async () => {
    const served = await servedModels(refusing("kimi-k3", "kimi-k2.7-code"), "kimi", catalogOf(["kimi-k3", "kimi-k2.7-code"]));
    expect(served.models.map((model) => model.id)).toEqual(["kimi-k3", "kimi-k2.7-code"]);
    expect(served.default).toBe("kimi-k3");
});

test("the filter only drops what the asked-for provider was refused", async () => {
    const served = await servedModels(refusing(), "codex", catalogOf(["gpt-6-astra"]));
    expect(served.models.map((model) => model.id)).toEqual(["gpt-6-astra"]);
});

/* 2026-12-23: a refusal of a model the plan lacks was kept under its provider and model alone, so one account on a smaller plan
   took the model off every other account of the provider for a day. Named, it is that account's. */
const OFFERED = ["composer-2.5", "claude-opus-5-5"];
const offered = async (deps: ServiceabilityDeps) => (await servedModels(deps, "cursor", catalogOf(OFFERED))).models.map((model) => model.id);

test("a model one account's plan lacks stays offered for the others", async () => {
    expect(await offered(standing("cursor", [lacks("claude-opus-5-5", "a")], connected("a", "b")))).toEqual(OFFERED);
});

test("a model every connected account's plan lacks is hidden, whoever else was refused it", async () => {
    const both = [lacks("claude-opus-5-5", "a"), lacks("claude-opus-5-5", "b")];
    expect(await offered(standing("cursor", both, connected("a", "b")))).toEqual(["composer-2.5"]);
    // The refusal of an account since disconnected hides nothing from the one connected after it.
    expect(await offered(standing("cursor", both, connected("b", "c")))).toEqual(OFFERED);
    // Each account refused a model of its own leaves both offered: each runs the other's.
    expect(await offered(standing("cursor", [lacks("claude-opus-5-5", "a"), lacks("composer-2.5", "b")], connected("a", "b")))).toEqual(OFFERED);
});

test("every model refused on every account keeps the catalog whole, as every nameless one does", async () => {
    const all = OFFERED.flatMap((model) => ["a", "b"].map((account) => lacks(model, account)));
    expect(await offered(standing("cursor", all, connected("a", "b")))).toEqual(OFFERED);
});

test("a model named accounts were refused stays offered where no account is connected, or none can be read", async () => {
    const { lines, logger } = recordingLogger();
    expect(await offered(standing("cursor", [lacks("claude-opus-5-5", "a")], connected()))).toEqual(OFFERED);
    const unread = { ...standing("cursor", [lacks("claude-opus-5-5", "a")], () => Promise.reject(new Error("auth store unreadable"))), logger };
    expect(await offered(unread)).toEqual(OFFERED);
    expect(lines.map((line) => line["message"])).toEqual(["model catalog: the accounts could not be read, so no model is hidden by the ones refused it"]);
});

// A model whose allowance is spent is not a refused one: it comes back on its own, so it stays on the catalog and every
// surface judges the wait from the accounts and the refusals on file (plan-pools.ts fleetCapacity), never from a mark
// the catalog carries (2026-10-09: a mark nothing cleared greyed a model whose turns went through).
test("the catalog carries no capacity of its own: a spent model stays listed as served", async () => {
    const served = await servedModels(refusing(), "codex", catalogOf(["gpt-5.6-sol", "gpt-5.6-terra"]));
    expect(served.models).toEqual([
        { id: "gpt-5.6-sol", label: "gpt-5.6-sol" },
        { id: "gpt-5.6-terra", label: "gpt-5.6-terra" },
    ]);
});

test("every minted provider seeds a non-empty floor whose head survives the catalog's own ordering", () => {
    for (const provider of MINTED_PROVIDERS) {
        const seed = seedModelsOf(provider);
        expect(seed.length, `${provider} seeds nothing`).toBeGreaterThan(0);
        const sorted = [...seed].toSorted((left, right) => compareUnrankedModelIds(left.id, right.id));
        expect(sorted[0]?.id, `${provider}'s seed does not lead with the model its ordering would pick`).toBe(seed[0]?.id);
        for (const model of seed) {
            expect(model.label.trim(), `${provider} seeds a model with no label`).not.toBe("");
        }
    }
});

// A model leaving the picker left no trace; each change of the served ids is one line naming what came and went.
test("the catalog change log writes the starting list, then only what was added or removed", () => {
    const { lines, logger } = recordingLogger();
    const changes = createCatalogChangeLog();
    const models = (...ids: string[]): Model[] => ids.map((id) => ({ id, label: id }));
    changes.note(logger, "gemini", models("gemini-3-pro", "gemini-3-flash"));
    changes.note(logger, "gemini", models("gemini-3-flash", "gemini-3-pro"));
    changes.note(logger, "gemini", models("gemini-3-flash", "gemini-3.5-pro"));
    expect(lines.map((line) => line["message"])).toEqual([
        "model catalog: gemini serves 2 models",
        "model catalog: gemini added gemini-3.5-pro; removed gemini-3-pro",
    ]);
    expect(lines[1]).toMatchObject({ provider: "gemini", added: ["gemini-3.5-pro"], removed: ["gemini-3-pro"], count: 2 });
});
