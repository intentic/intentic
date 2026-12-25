import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { createTranslatorCatalog } from "./translator-catalog.js";

// As CLIProxyAPI lists a subscription's models: in registry order, media models and tiers the plan lacks among them.
const LISTED: readonly Model[] = [
    { id: "kimi-k2.6", label: "Kimi K2.6" },
    { id: "kimi-k3", label: "Kimi K3", description: "Flagship", efforts: ["low", "high", "max"] },
    { id: "kimi-k3-image", label: "Kimi K3 Image" },
    { id: "kimi-k3.1-pro-highspeed", label: "Kimi K3.1 Pro Highspeed" },
];
const SEED: readonly Model[] = [{ id: "kimi-k3", label: "Kimi K3" }];

test("the list opens on the newest model, less the media models and what every credential's plan refused", async () => {
    const catalog = await createTranslatorCatalog(
        { models: async () => [...LISTED], refusedModels: async () => ["kimi-k3.1-pro-highspeed"] },
        "kimi",
        SEED,
    ).models();

    expect(catalog).toEqual({ models: ["kimi-k3", "kimi-k2.6"].map((id) => LISTED.find((model) => model.id === id)!), default: "kimi-k3" });
});

test("a translator still booting answers the seed, and is asked again rather than cached", async () => {
    const models = jest.fn<() => Promise<Model[]>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([{ id: "kimi-k4", label: "Kimi K4" }]);
    const catalog = createTranslatorCatalog({ models, refusedModels: async () => [] }, "kimi", SEED);

    expect((await catalog.models()).default).toBe("kimi-k3");
    expect((await catalog.models()).default).toBe("kimi-k4");
});
