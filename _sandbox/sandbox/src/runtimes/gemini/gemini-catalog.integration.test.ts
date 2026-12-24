import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testConfig } from "../../env.config.testing.js";
import { createGeminiCatalog } from "./gemini-catalog.js";

// The translator's list is the catalog. Its ids are its own: it serves `gemini-3.8-flash-high` while Google's account
// metadata names `gemini-3.8-flash-tiered`, and turns on the translator's id run. Nothing may hide a listed id for
// lacking an exact twin in Google's metadata; a model Google really refuses is learned from its 404 (opencode-agent.ts).

let root: string;
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "gemini-catalog-"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const translatorListing = (ids: readonly string[]): typeof fetch =>
    Object.assign(
        async (url: Parameters<typeof fetch>[0]) =>
            new Response(
                JSON.stringify(
                    String(url).endsWith("/v1beta/models") ? { models: [] } : { data: ids.map((id) => ({ id, owned_by: "antigravity" })) },
                ),
            ),
        { preconnect: () => undefined },
    );

// 2026-12-18: the translator lists `paper-volcano-eap`, which Google had retired for an image model. No allowance covers it,
// so agents were offered it as "not metered", and one ran a turn on it.
test("a model Google lists as retired is not offered, by its exact id", async () => {
    const config = { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } };
    const listing = translatorListing(["gemini-2.5-flash", "gemini-2.5-flash-lite", "paper-volcano-eap"]);
    const offered = async (retiredModels: () => Promise<string[]>, name: string) =>
        (await createGeminiCatalog(config, join(root, name), listing, { models: async () => [], retiredModels }).models()).models.map((model) => model.id).sort();

    expect(await offered(async () => ["paper-volcano-eap", "gemini-2.5-flash"], "retired.json")).toEqual(["gemini-2.5-flash-lite"]);
    // Readings that cannot be read retire nothing.
    expect(await offered(() => Promise.reject(new Error("no store")), "unread.json")).toEqual(["gemini-2.5-flash", "gemini-2.5-flash-lite", "paper-volcano-eap"]);
});

test("every Google model the translator lists is offered, -high ids included", async () => {
    const listed = ["gemini-3.8-flash-high", "gemini-3.7-flash-high", "claude-opus-4-6-thinking"];
    const catalog = createGeminiCatalog(
        { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
        join(root, "models.json"),
        translatorListing(listed),
    );

    expect((await catalog.models()).models.map((model) => model.id).sort()).toEqual([...listed].sort());
    expect((await catalog.live())?.map((model) => model.id).sort()).toEqual([...listed].sort());
});
