import { toAccount } from "../devin/accounts/devin-credentials.js";
import { accountCatalog } from "./account-catalog.js";

const accounts = [
    { id: "free", plan: " Free ", connectedAt: 1, apiKey: "first" },
    { id: "paid", plan: "Pro", connectedAt: 2, apiKey: "second" },
];

const catalogOf = (discover: (account: { id: string }) => Promise<string[]>, ttlMs = 60_000) =>
    accountCatalog({
        accounts: async () => accounts,
        discover,
        ttlMs,
        idOf: (model) => model,
        seed: ["seed"],
        toStored: (models) => [...models],
        fromStored: (models) => models,
        fromLive: (models) => [...models],
    });

test("the picker and account rows share one probe per sign-in, and each turn sees its own model list", async () => {
    const probed: string[] = [];
    const catalog = catalogOf(async ({ id }) => {
        probed.push(id);
        return id === "free" ? ["shared"] : ["paid-only", "shared"];
    });
    const rows = accounts.map(toAccount);
    const [listed, models] = await Promise.all([catalog.withModels(rows), catalog.models()]);
    expect(models).toEqual(["shared", "paid-only"]);
    expect(listed).toMatchObject([
        { id: "free", freeTier: true, models: ["shared"] },
        { id: "paid", freeTier: false, models: ["paid-only", "shared"] },
    ]);
    expect(await catalog.models("paid")).toEqual(["paid-only", "shared"]);
    expect(await catalog.models("free")).toEqual(["shared"]);
    expect(probed).toEqual(["free", "paid"]);
    catalog.forget();
    expect(await catalog.withModels([rows[0]!])).toEqual([rows[0]!]);
    expect(probed).toHaveLength(2);
});

test("a failed refresh cannot keep a free account eligible from an old offer or a fallback list", async () => {
    let available = true;
    const catalog = catalogOf(async ({ id }) => available || id === "paid" ? ["shared"] : [], 0);
    const rows = accounts.map(toAccount);
    expect((await catalog.withModels(rows))[0]?.models).toEqual(["shared"]);
    available = false;
    const refreshed = await catalog.withModels(rows);
    expect(refreshed[0]?.models).toBeUndefined();
    expect(refreshed[1]?.models).toEqual(["shared"]);

    const offline = catalogOf(async () => []);
    expect(await offline.models()).toEqual(["seed"]);
    expect(await offline.withModels(rows)).toEqual(rows);
});
