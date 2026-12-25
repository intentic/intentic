import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type MintedProvider, mintedVariants } from "@intentic/sandbox-contract/models/provider-specs";
import { type Model, ModelSchema } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { jsonFile } from "../../store/json-file.js";
import { createMintedCatalog } from "./minted-catalog.js";
import type { StoredKeyAccount } from "./minted-credentials.js";

// A minted provider's own reading of its vendor's /models; the ladder under it is model-catalog's.

const SEED: readonly Model[] = [
    { id: "glm-5.4", label: "GLM-5.4" },
    { id: "glm-5.3", label: "GLM-5.3" },
];

const catalogOf = async (provider: MintedProvider, respond: () => Response, accounts: readonly Partial<StoredKeyAccount>[] = [{}]) => {
    const variant = mintedVariants(provider)![0]!;
    const seen: { url: string; authorization: string | null }[] = [];
    // SAFETY: the catalog passes a URL string and an init, and reads only the answer's status and body.
    const fetchImpl = (async (url: string, init?: RequestInit) => {
        seen.push({ url, authorization: new Headers(init?.headers).get("authorization") });
        return respond();
    }) as unknown as typeof fetch;
    const { models, default: opensOn } = await createMintedCatalog({
        provider,
        variant,
        store: { credentials: async () => accounts.map((account) => ({ id: "a", apiKey: "test-key", variant: variant.id, connectedAt: 1, ...account })) },
        seed: SEED,
        file: jsonFile<Model[]>(join(await mkdtemp(join(tmpdir(), "minted-catalog-")), "models.json"), {
            parse: (raw) => z.array(ModelSchema).safeParse(raw).data,
            fallback: () => [],
        }),
        fetchImpl,
    }).models();
    return { ids: models.map((model) => model.id), windows: models.map((model) => model.contextWindow), opensOn, seen };
};

const listing = (ids: readonly string[]) => (): Response => Response.json({ data: ids.map((id) => ({ id })) });

// What each vendor's platform lists beside its chat models (dev.meta.ai/docs/models and docs.z.ai, read 2026-12-22). The
// head of the list is what a fresh conversation opens on, and Meta's was an image segmenter.
test.each([
    [
        "meta",
        ["sam-3.1", "muse-image-2.0", "muse-video-2.0", "muse-voice-transcribe-1.0", "muse-realtime-voice-1.0", "muse-ember-1.1", "muse-spark-1.3", "muse-wonder-1.0"],
        ["muse-spark-1.3", "muse-wonder-1.0", "muse-ember-1.1"],
    ],
    ["zai", ["glm-asr-2512", "glm-image", "glm-ocr", "cogview-4", "glm-5.3-flash", "glm-5.3", "glm-5.4"], ["glm-5.4", "glm-5.3", "glm-5.3-flash"]],
] as const)("%s's picker offers the models that chat, its best one first", async (provider, listed, offered) => {
    expect(await catalogOf(provider, listing(listed))).toMatchObject({ ids: [...offered], opensOn: offered[0] });
});

// Not x-api-key: turns speak the Anthropic Messages API, but the catalog is read over the OpenAI-compatible surface.
test("the list is asked of the estate's own address, with its key as a bearer", async () => {
    const { seen } = await catalogOf("zai", listing(["glm-5.4"]));
    expect(seen).toEqual([{ url: "https://api.z.ai/api/coding/paas/v4/models", authorization: "Bearer test-key" }]);
});

// An empty catalog also breaks routedModel, which needs a default to resolve a turn. A key minted on another estate is
// not used here: it can be answered by a host listing models it cannot run.
test.each([
    ["a refused key", () => new Response("unauthorized", { status: 401 }), [{}], 1],
    ["a body that is no catalog", () => new Response("<html>gateway</html>"), [{}], 1],
    ["a list with nothing that chats", listing(["glm-image"]), [{}], 1],
    ["nobody signed in", listing(["never-reached"]), [], 0],
    ["only another estate's key", listing(["never-reached"]), [{ variant: "some-other-estate" }], 0],
])("%s leaves the picker on its floor", async (_title, respond, accounts, asked) => {
    const { ids, opensOn, seen } = await catalogOf("zai", respond, accounts);
    expect({ ids, opensOn, asked: seen.length }).toEqual({ ids: ["glm-5.4", "glm-5.3"], opensOn: "glm-5.4", asked });
});

// Z.ai's /models lists ids alone, and Codex, told nothing, counts 258k for a model that takes 1M. One nobody has measured
// says nothing rather than a guess.
test("Z.ai's models say how much each takes, live or from the floor", async () => {
    expect(await catalogOf("zai", listing(["glm-9", "glm-5.4", "glm-5-turbo"]))).toMatchObject({
        ids: ["glm-9", "glm-5.4", "glm-5-turbo"],
        windows: [undefined, 1_048_576, 200_000],
    });
    expect((await catalogOf("zai", () => new Response("", { status: 401 }))).windows).toEqual([1_048_576, 1_048_576]);
});
