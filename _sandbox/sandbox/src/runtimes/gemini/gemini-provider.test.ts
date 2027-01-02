import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { context, servicesWith, turn } from "../../agent/run/turn/turn-plan.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { planGeminiTurn } from "./gemini-provider.js";
import type { GeminiModel } from "./gemini-models.js";

// What the Google channel does with the model a turn names. The channel vends one row per model AND per thinking level
// (Claude Opus beside Gemini Pro), each metered on its own allowance, so which id is sent is not a detail: substituting
// spends a different allowance than the one the user chose.

const OFFERED: readonly GeminiModel[] = [
    { id: "claude-opus-4-6-thinking", label: "Claude Opus 4.6 (Thinking)", inputModalities: ["text", "image"] },
    { id: "gemini-3.1-pro-low", label: "Gemini 3.1 Pro (Low)", inputModalities: ["text", "image"] },
];

// `live` undefined is a translator that has never listed a Google model, while `models` still falls back to the seed.
const geminiServices = (
    models: readonly GeminiModel[] = OFFERED,
    served: { live: readonly GeminiModel[] | undefined } = { live: models },
    overrides: Partial<Services> = {},
): Services =>
    servicesWith({
        config: { ...testConfig, translator: { url: "http://127.0.0.1:8788", token: "local" } },
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
            accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [{ name: "google", label: "google" }] }),
        }),
        geminiModels: unstubbed<Services["geminiModels"]>("geminiModels", {
            models: async () => ({ models: [...models], default: models[0]?.id ?? "" }),
            live: async () => served.live,
        }),
        async *geminiAgent() {},
        // The daemon's own servers ride every planned turn (daemon-tools/door-tools.ts); the deps server names its conversation.
        agents: unstubbed<Services["agents"]>("agents", { entry: () => undefined }),
        ...overrides,
    });

test.each([
    ["the pinned model the channel offers", "gemini-3.1-pro-low", "gemini-3.1-pro-low"],
    ["the catalog default for a turn that names none", undefined, "claude-opus-4-6-thinking"],
    // The wire allows it, and means the same as absent.
    ["the catalog default for an empty id", "", "claude-opus-4-6-thinking"],
])("sends %s", async (_what, model, sent) => {
    expect(await planGeminiTurn(geminiServices(), turn({ model }), context, [])).toMatchObject({ ok: true, request: { spec: { model: sent } } });
});

test("refuses a pin the channel has stopped offering instead of running on the catalog default", async () => {
    // Opus de-listed, as the channel does while it is out of capacity for it; the catalog's own grace window has run
    // out by the time a plan sees a list without it.
    const plan = await planGeminiTurn(geminiServices([OFFERED[1]!]), turn({ model: "claude-opus-4-6-thinking" }), context, []);

    expect(plan).toEqual({ ok: false, code: "model-unavailable", message: expect.stringContaining("claude-opus-4-6-thinking") });
});

test("refuses a turn the translator has no Google model to serve, instead of sending it to fail as unknown", async () => {
    // A connected account the translator cannot use (not loaded, or switched off): the picker still shows the seed.
    const plan = await planGeminiTurn(geminiServices(OFFERED, { live: undefined }), turn({ model: "claude-opus-4-6-thinking" }), context, []);

    // Coded as the provider's: `uncoded` climbs the stop ladder as a turn death and reports as ours to the problem feed.
    expect(plan).toEqual({ ok: false, code: "provider-outage", message: expect.stringContaining("isn't serving any Google model") });
});

test("refuses without a translator or a Google account under subscription-required, never uncoded", async () => {
    const noTranslator = geminiServices(OFFERED, { live: undefined }, { config: { ...testConfig, translator: { url: "", token: "" } } });
    const noAccount = geminiServices(
        OFFERED,
        { live: undefined },
        {
            cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
                accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [] }),
            }),
        },
    );

    const plans = [
        await planGeminiTurn(noTranslator, turn({ model: "claude-opus-4-6-thinking" }), context, []),
        await planGeminiTurn(noAccount, turn({ model: "claude-opus-4-6-thinking" }), context, []),
    ];
    for (const plan of plans) {
        expect(plan).toMatchObject({ ok: false, code: "subscription-required" });
    }
});

// Gemini rides OpenCode: the turn's leased mounts are forwarded, followed by the daemon's own servers.
test("hands the turn its remote MCP servers, the contact first and the daemon's own after", async () => {
    const contact = { name: "ops", url: "http://127.0.0.1:8787/mcp/ops", token: "turn-bearer", timeoutMs: 120_000 };
    const services = geminiServices(OFFERED, { live: OFFERED }, { contactMounts: async () => [contact] });

    const plan = await planGeminiTurn(services, turn({ model: "gemini-3.1-pro-low", conversationId: "chat-1" }), context, []);
    if (!plan.ok) {
        throw new Error(`planning refused the turn: ${plan.message}`);
    }

    const remote = plan.request.tools.remote ?? [];
    expect(remote[0]).toEqual(contact);
    expect(remote.map((tool) => tool.name)).toEqual(expect.arrayContaining(["ui", "subagents", "watch"]));
});
