import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { createKimiCatalog } from "./kimi-catalog.js";

const noRefusals = async (): Promise<string[]> => [];

test("uses CLIProxyAPI's provider-scoped Kimi definitions and ranks the frontier first", async () => {
    const models = jest.fn(async (): Promise<Model[]> => [
        { id: "kimi-k2.6", label: "Kimi K2.6" },
        { id: "kimi-k3", label: "Kimi K3", description: "Flagship", efforts: ["low", "high", "max"] },
        { id: "kimi-k2.7-code-highspeed", label: "Kimi K2.7 Code HighSpeed" },
        { id: "kimi-k2.7-code", label: "Kimi K2.7 Code" },
    ]);

    const catalog = await createKimiCatalog({ models, refusedModels: noRefusals }).models();

    expect(models).toHaveBeenCalledWith("kimi");
    expect(catalog.models.map((model) => model.id)).toEqual(["kimi-k3", "kimi-k2.7-code", "kimi-k2.7-code-highspeed", "kimi-k2.6"]);
    expect(catalog.models[0]).toEqual({ id: "kimi-k3", label: "Kimi K3", description: "Flagship", efforts: ["low", "high", "max"] });
    expect(catalog.default).toBe("kimi-k3");
});

test("a model every credential's plan refused leaves the catalog however the translator's table lists it", async () => {
    const models = jest.fn(async (): Promise<Model[]> => [
        { id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro", efforts: ["low", "high", "max"] },
        { id: "kimi-k3.1-pro-highspeed", label: "Kimi K3.1 Pro Highspeed", efforts: ["low", "high", "max"] },
    ]);
    const refusedModels = jest.fn(async (): Promise<string[]> => ["kimi-k3.1-pro-highspeed"]);

    const catalog = await createKimiCatalog({ models, refusedModels }).models();

    expect(refusedModels).toHaveBeenCalledWith("kimi");
    expect(catalog.models.map((model) => model.id)).toEqual(["kimi-k3.1-pro"]);
    expect(catalog.default).toBe("kimi-k3.1-pro");
});

test("serves a K3 floor while CLIProxyAPI is still booting and retries instead of caching it", async () => {
    const models = jest
        .fn<() => Promise<Model[]>>()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce([{ id: "kimi-k4", label: "Kimi K4" }]);
    const catalog = createKimiCatalog({ models, refusedModels: noRefusals });

    const floor = await catalog.models();
    expect(floor.models.map((model) => model.id)).toContain("kimi-k3");
    // The seed's frontier row heads the floor.
    expect(floor.default).toBe("kimi-k3.1-pro");
    expect((await catalog.models()).default).toBe("kimi-k4");
    expect(models).toHaveBeenCalledTimes(2);
});
