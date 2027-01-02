import { TranslatorCatalogSchema } from "@intentic/sandbox-contract/schemas/providers/translator-catalog";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { Hono } from "hono";
import { pino } from "pino";
import type { AppEnv } from "../../../app-env.js";
import { serveRawRoutes } from "../../../http/raw-route-server.js";
import { createTranslatorCatalog } from "../../models/translator-catalog.js";
import { translatorCatalogUrl } from "../translator-catalog-source.js";
import { translatorGatewayRawRoutes } from "../translator-gateway.routes.js";
import { translatorGatewayFake } from "../translator-gateway.testing.js";
import { tableModels } from "../translator-table.js";

const FLASH = "kimi-k3.2-flash";
const official = {
    claude: [{ id: "claude-opus-5-5" }],
    gemini: [{ id: "gemini-4-neon" }],
    vertex: [{ id: "vertex-model" }],
    aistudio: [{ id: "aistudio-model" }],
    "codex-plus": [{ id: "gpt-6.2-sol" }],
    "codex-pro": [{ id: "gpt-6.3-astra" }],
    copilot: [{ id: "copilot-model" }],
    meta: [{ id: "muse-wonder" }],
    "google-ultra": [{ id: "google-ultra-model" }],
    kimi: [{ id: "kimi-k3.1-pro", context_length: 1_048_576, thinking: { zero_allowed: true } }],
    xai: [{ id: "grok-4.7", context_length: 500_000 }],
    antigravity: [{ id: "gemini-4-neon", native_capabilities: { web_search: true } }],
    "codex-free": [{ id: "gpt-6-luna" }],
    "codex-team": [{ id: "gpt-6-luna" }, { id: "gpt-6.3-astra" }],
    future: [{ id: "another-model", new_field: ["a", "b"] }],
};

const app = serveRawRoutes(
    new Hono<AppEnv>(),
    translatorGatewayRawRoutes({ translatorGateway: translatorGatewayFake(), logger: pino({ level: "silent" }) }),
);
const url = translatorCatalogUrl(7777);
const refresh = () => app.request(url);
afterEach(() => unstubAllGlobals());

test("the translator's own ticket is required before either catalog host is contacted", async () => {
    const get = jest.fn();
    stubGlobal("fetch", get);
    expect((await app.request(`${url}-wrong`)).status).toBe(404);
    expect(get).not.toHaveBeenCalled();
});

test("only Kimi gains a row, which the picker ranks, offers effort for and can withdraw", async () => {
    stubGlobal("fetch", async () => Response.json(official));
    const catalog = TranslatorCatalogSchema.parse(await (await refresh()).json());
    const flash = catalog.kimi.at(-1);
    expect(flash).toMatchObject({
        id: FLASH,
        type: "kimi",
        context_length: 1_048_576,
        max_completion_tokens: 65_536,
        thinking: { zero_allowed: false, levels: ["low", "high", "max"] },
        supportedInputModalities: ["text", "image", "video"],
        supportedOutputModalities: ["text"],
    });
    expect({ ...catalog, kimi: catalog.kimi.slice(0, -1) }).toEqual(official);

    const reach = {
        managementUrl: "http://translator.test",
        managementToken: "test",
        fetchFn: Object.assign(async () => Response.json({ models: catalog.kimi }), { preconnect: fetch.preconnect }),
    };
    const picker = (refused: string[]) =>
        createTranslatorCatalog({ models: () => tableModels(reach, "kimi"), refusedModels: async () => refused }, "kimi", []).models();
    const listed = await picker([]);
    expect(listed.models.map((model) => model.id)).toEqual([FLASH, `kimi-k3.1-pro`]);
    expect(listed.default).toBe(FLASH);
    expect(listed.models).toContainEqual({ id: FLASH, label: "Kimi K3.2 Flash", efforts: ["low", "high", "max"] });
    expect((await picker([FLASH])).models.map((model) => model.id)).toEqual(["kimi-k3.1-pro"]);
});

test("a later refresh picks up other providers' changes and yields to the official Flash definition", async () => {
    const next = {
        ...official,
        kimi: [...official.kimi, { id: FLASH, display_name: "Official", context_length: 123 }],
        xai: [...official.xai, { id: "grok-new", context_length: 600_000 }],
    };
    stubGlobal("fetch", jest.fn().mockResolvedValueOnce(Response.json(official)).mockResolvedValueOnce(Response.json(next)));
    expect((await refresh()).status).toBe(200);
    expect(await (await refresh()).json()).toEqual(next);
});

test("an incomplete primary falls through to the official mirror without forwarding credentials", async () => {
    const asked: string[] = [];
    stubGlobal("fetch", async (input: string, init: RequestInit) => {
        asked.push(input);
        expect(init.headers).toBeUndefined();
        return Response.json(asked.length === 1 ? { ...official, xai: [] } : official);
    });
    expect((await app.request(url, { headers: { authorization: "Bearer private" } })).status).toBe(200);
    expect(asked).toEqual([
        "https://raw.githubusercontent.com/router-for-me/models/refs/heads/main/models.json",
        "https://models.router-for.me/models.json",
    ]);
});

test.each([
    [
        "unreachable",
        async () => {
            throw new Error("offline");
        },
    ],
    ["non-200", async () => Response.json(official, { status: 503 })],
    ["not JSON", async () => new Response("{")],
    ["oversized", async () => Response.json(official, { headers: { "content-length": "9000000" } })],
    ["only Kimi", async () => Response.json({ kimi: official.kimi })],
    ["duplicate IDs", async () => Response.json({ ...official, xai: [...official.xai, ...official.xai] })],
    ["invalid row", async () => Response.json({ ...official, kimi: [null] })],
] as const)("two bad responses (%s) leave the translator on its last good catalog", async (_reason, answer) => {
    const get = jest.fn(answer);
    stubGlobal("fetch", get);
    expect((await refresh()).status).toBe(502);
    expect(get).toHaveBeenCalledTimes(2);
});
