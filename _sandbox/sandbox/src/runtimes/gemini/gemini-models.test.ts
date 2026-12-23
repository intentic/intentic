import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { discoverGeminiModels, foldLevels, type GeminiModel, isChatModel, SEED_GEMINI_MODELS } from "./gemini-models.js";

const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

// Fakes the translator's two discovery endpoints: /v1/models (which channel each id belongs to) and /v1beta/models
// (Gemini's own display names and modalities).
const translator = (
    models: { id: string; owned_by: string }[],
    // Token limits as Google spells them, malformed ones included, which discovery must drop.
    published: { name: string; displayName?: string; supportedInputModalities?: string[]; inputTokenLimit?: unknown; outputTokenLimit?: unknown }[] = [],
) =>
    Object.assign(
        async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
            const target = String(url);
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer local-bearer");
            if (target.endsWith("/v1beta/models")) {
                return jsonResponse({ models: published });
            }
            // Trailing slash on the configured URL is normalized away.
            expect(target).toBe("http://127.0.0.1:8788/v1/models");
            return jsonResponse({ data: models });
        },
        { preconnect: () => undefined },
    );

test("humanizeModelId title-cases the tokens and leaves version segments alone", () => {
    expect(humanizeModelId("gemini-3.1-pro-low")).toBe("Gemini 3.1 Pro Low");
    expect(humanizeModelId("gemini-3-flash")).toBe("Gemini 3 Flash");
});

test("isChatModel drops the image/audio/embedding endpoints the channel ships beside its chat models", () => {
    expect(isChatModel("gemini-pro-agent")).toBe(true);
    expect(isChatModel("claude-opus-4-6-thinking")).toBe(true);
    expect(isChatModel("gemini-3.1-flash-image")).toBe(false);
    expect(isChatModel("imagen-4.0-generate-001")).toBe(false);
    expect(isChatModel("gemini-nano-banana-3")).toBe(false);
    // Antigravity's background safety classifier, kept out of Google's own picker.
    expect(isChatModel("gemini-4-hydrogen-sonar")).toBe(false);
});

test("keeps every model the Google channel vends, Claude and GPT-OSS included", async () => {
    const fake = translator([
        { id: "gemini-pro-agent", owned_by: "antigravity" },
        { id: "claude-opus-4-6-thinking", owned_by: "antigravity" },
        { id: "claude-opus-5-5-high", owned_by: "antigravity" },
        { id: "gpt-oss-120b-medium", owned_by: "antigravity" },
        { id: "gemini-3.1-flash-image", owned_by: "antigravity" },
        { id: "gpt-5.6-sol", owned_by: "openai" },
        { id: "claude-sonnet-4-6", owned_by: "anthropic" },
    ]);

    expect((await discoverGeminiModels("http://127.0.0.1:8788/", "local-bearer", fake))?.map((model) => model.id)).toEqual([
        "gemini-pro-agent",
        "claude-opus-4-6-thinking",
        "claude-opus-5-5-high",
        "gpt-oss-120b-medium",
    ]);
});

test("drops credential-pinned aliases registered with an account prefix", async () => {
    const fake = translator([
        { id: "gemini-pro-agent", owned_by: "antigravity" },
        { id: "claude-opus-4-6-thinking", owned_by: "antigravity" },
        { id: "ic-036f37a3ae/gemini-pro-agent", owned_by: "antigravity" },
        { id: "ic-036f37a3ae/claude-opus-4-6-thinking", owned_by: "antigravity" },
        { id: "ic-0565a5769c/claude-opus-4-6-thinking", owned_by: "antigravity" },
    ]);

    expect((await discoverGeminiModels("http://127.0.0.1:8788/", "local-bearer", fake))?.map((model) => model.id)).toEqual([
        "gemini-pro-agent",
        "claude-opus-4-6-thinking",
    ]);
});

test("labels a model as its vendor publishes it, since no rule recovers that name from the id", async () => {
    // gemini-pro-agent humanizes to a model that doesn't exist; the translator's own display name is what shows.
    const fake = translator(
        [
            { id: "gemini-pro-agent", owned_by: "antigravity" },
            { id: "gemini-3-flash", owned_by: "antigravity" },
            { id: "gemini-4-argon", owned_by: "antigravity" },
        ],
        [
            { name: "models/gemini-pro-agent", displayName: "Gemini 3.1 Pro (High)" },
            // A display name that only repeats the id is no name.
            { name: "models/gemini-4-argon", displayName: "gemini-4-argon" },
        ],
    );

    expect((await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake))?.map((model) => model.label)).toEqual([
        "Gemini 3.1 Pro (High)",
        // Unpublished id falls back to the humanized form rather than dropping out.
        "Gemini 3 Flash",
        "Gemini 4 Argon",
    ]);
});

// OpenCode registers this channel as a custom provider: an omitted capability defaults to false, so a model whose
// modalities lack "image" has images stripped from the request.
test("carries each model's published input modalities, so the runtime is not left assuming text-only", async () => {
    const fake = translator(
        [
            { id: "claude-opus-4-6-thinking", owned_by: "antigravity" },
            { id: "gemini-pro-agent", owned_by: "antigravity" },
            { id: "gpt-oss-120b-medium", owned_by: "antigravity" },
        ],
        [
            { name: "models/claude-opus-4-6-thinking", supportedInputModalities: ["text", "image"] },
            // Unknown modality names are dropped, not passed through: one bad word here fails the whole runtime's boot.
            { name: "models/gemini-pro-agent", supportedInputModalities: ["text", "image", "audio", "video", "3d"] },
            { name: "models/gpt-oss-120b-medium", supportedInputModalities: ["text"] },
        ],
    );

    expect(await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake)).toEqual([
        { id: "claude-opus-4-6-thinking", label: "Claude Opus 4.6 Thinking", inputModalities: ["text", "image"] },
        { id: "gemini-pro-agent", label: "Gemini Pro Agent", inputModalities: ["text", "image", "audio", "video"] },
        { id: "gpt-oss-120b-medium", label: "GPT OSS 120b Medium", inputModalities: ["text"] },
    ]);
});

test("a model the channel publishes nothing about is assumed to take images, because the other guess fails silently", async () => {
    const fake = translator([{ id: "kimi-k3", owned_by: "antigravity" }], [{ name: "models/kimi-k3", displayName: "Kimi K3" }]);

    expect(await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake)).toEqual([
        { id: "kimi-k3", label: "Kimi K3", inputModalities: ["text", "image"] },
    ]);
});

test("parses optional display JSON without trusting malformed labels or modality entries", async () => {
    const fake = Object.assign(
        async (url: Parameters<typeof fetch>[0]) =>
            jsonResponse(
                String(url).endsWith("/v1beta/models")
                    ? {
                          models: [
                              null,
                              { name: 123 },
                              { name: "models/gemini-pro-agent", displayName: 123, supportedInputModalities: ["text", "image", "3d", 123] },
                          ],
                      }
                    : { data: [{ id: "gemini-pro-agent", owned_by: "antigravity" }] },
            ),
        { preconnect: () => undefined },
    );
    expect(await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake)).toEqual([
        { id: "gemini-pro-agent", label: "Gemini Pro Agent", inputModalities: ["text", "image"] },
    ]);
});

test("an unreadable advertisement is unknown, not an authoritative empty catalog", async () => {
    const fake = Object.assign(async () => jsonResponse({ error: "unauthorized" }, 401), { preconnect: () => undefined });
    expect(await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake)).toBe(undefined);
});

test("a successful empty advertisement is distinct from a failed read", async () => {
    expect(await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", translator([]))).toEqual([]);
});

test.each([{ data: {} }, {}, { data: [null] }, { data: [{ owned_by: "antigravity" }] }])(
    "a malformed advertisement remains unknown: %j",
    async (body) => {
        const fake = Object.assign(async () => jsonResponse(body), { preconnect: () => undefined });
        expect(await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake)).toBe(undefined);
    },
);

test("bounds and cancels a stalled advertisement read", async () => {
    jest.useFakeTimers();
    const signals: AbortSignal[] = [];
    const fake = Object.assign(
        async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
            new Promise<Response>((_resolve, reject) => {
                const signal = init?.signal;
                if (signal === undefined || signal === null) {
                    throw new Error("discovery omitted its cancellation signal");
                }
                signals.push(signal);
                signal.addEventListener("abort", () => reject(new Error("request aborted")), { once: true });
            }),
        { preconnect: () => undefined },
    );
    try {
        const result = discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake);
        await advanceTimersByTimeAsync(8_000);
        expect(await result).toBe(undefined);
        expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    } finally {
        jest.useRealTimers();
    }
});

test("the seed floor is non-empty and passes its own filter, so a turn always resolves a usable model", () => {
    expect(SEED_GEMINI_MODELS.length).toBeGreaterThan(0);
    expect(SEED_GEMINI_MODELS.every((model) => isChatModel(model.id))).toBe(true);
    // The floor serves a turn before discovery lands, so it must declare modalities, or the first turn is blind.
    expect(SEED_GEMINI_MODELS.every((model) => model.inputModalities.includes("text"))).toBe(true);
    expect(SEED_GEMINI_MODELS.some((model) => model.inputModalities.includes("image"))).toBe(true);
});

// The translator's management catalog is the one place a Google model's thinking scale is published: each model takes
// the tiers of the shared vocabulary its scale names, weakest first, and a spelling outside it is dropped.
test("carries each model's reasoning tiers as the translator's thinking scale names them, and none where it names none", async () => {
    const fake = translator([
        { id: "gemini-pro-agent", owned_by: "antigravity" },
        { id: "gpt-oss-120b-medium", owned_by: "antigravity" },
    ]);
    const scales = async () =>
        new Map([
            ["gemini-pro-agent", ["high", "auto", "low"]],
            ["gpt-oss-120b-medium", ["dynamic"]],
        ]);

    const models = await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake, scales);

    expect(models?.map((model) => [model.id, model.efforts])).toEqual([
        ["gemini-pro-agent", ["low", "high"]],
        ["gpt-oss-120b-medium", undefined],
    ]);
});

test("a thinking scale that cannot be read costs the efforts, never the catalog", async () => {
    const fake = translator([{ id: "gemini-pro-agent", owned_by: "antigravity" }]);

    const models = await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake, async () => {
        throw new Error("management API refused");
    });

    expect(models?.map((model) => model.id)).toEqual(["gemini-pro-agent"]);
    expect(models?.[0]?.efforts).toBeUndefined();
});

// OpenCode takes a model it is not told the window of for a 200k one, and compacted 1M-window Gemini sessions at 170k
// every few steps (bucket-h64c, 2026-12-14): the window the translator publishes is carried to it, a malformed one dropped.
test("carries each model's published token limits, and none where nothing usable is published", async () => {
    const fake = translator(
        [
            { id: "gemini-4-hydrogen-high", owned_by: "antigravity" },
            { id: "gemini-3-flash", owned_by: "antigravity" },
            { id: "kimi-k3", owned_by: "antigravity" },
        ],
        [
            { name: "models/gemini-4-hydrogen-high", inputTokenLimit: 1_048_576, outputTokenLimit: 262_144 },
            { name: "models/gemini-3-flash", inputTokenLimit: "lots", outputTokenLimit: -1 },
        ],
    );

    expect((await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake))?.map(({ id, contextWindow, outputLimit }) => [id, contextWindow, outputLimit])).toEqual([
        ["gemini-4-hydrogen-high", 1_048_576, 262_144],
        ["gemini-3-flash", undefined, undefined],
        ["kimi-k3", undefined, undefined],
    ]);
});

// The channel vends its 16k tab-completion models beside its chat models; an agent turn's opening prompt alone is larger.
test("drops a model whose published window cannot hold an agent turn", async () => {
    const fake = translator(
        [
            { id: "tab_flash_lite_preview", owned_by: "antigravity" },
            { id: "gemini-3-flash", owned_by: "antigravity" },
        ],
        [
            { name: "models/tab_flash_lite_preview", inputTokenLimit: 16_384, outputTokenLimit: 4_096 },
            { name: "models/gemini-3-flash", inputTokenLimit: 131_072, outputTokenLimit: 65_536 },
        ],
    );

    expect((await discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fake))?.map((model) => model.id)).toEqual(["gemini-3-flash"]);
});

// The translator names every thinking level of a Google model as an id of its own beside the one id that takes the level
// as an effort; listed side by side, the picker offered each level as a model and the composer's meter as well.
const row = (id: string, label: string, efforts?: string[]): GeminiModel => ({ id, label, inputModalities: ["text"], ...(efforts === undefined ? {} : { efforts }) });

test("folds each level the scaled row offers, and the bare family id, into that row", () => {
    const folded = foldLevels([
        row("gemini-4-neon", "Gemini 4 Neon"),
        row("gemini-4-neon-low", "Gemini 4 Neon (Low)"),
        row("gemini-4-neon-high", "Gemini 4 Neon (High)"),
        row("gemini-4-neon-xhigh", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]),
        // Google's tiered capacity, named as the level itself ("Gemini 4 Neon (XHigh)").
        row("gemini-4-neon-tiered-high", "Gemini 4 Neon (High)"),
        row("gemini-4-neon-tiered-xhigh", "Gemini 4 Neon (XHigh)"),
        row("gemini-4-neon-lightning", "Gemini 4 Neon Lightning"),
    ]);

    expect(folded.map((model) => [model.id, model.foldedInto])).toEqual([
        ["gemini-4-neon", "gemini-4-neon-xhigh"],
        ["gemini-4-neon-low", "gemini-4-neon-xhigh"],
        ["gemini-4-neon-high", "gemini-4-neon-xhigh"],
        ["gemini-4-neon-xhigh", undefined],
        ["gemini-4-neon-tiered-high", "gemini-4-neon-xhigh"],
        ["gemini-4-neon-tiered-xhigh", "gemini-4-neon-xhigh"],
        // A model of its own whose id names no level.
        ["gemini-4-neon-lightning", undefined],
    ]);
});

test("the scaled row drops the level its label ends on, now that it stands for every level", () => {
    const folded = foldLevels([row("claude-opus-5-5-low", "Claude Opus 5.5 (Low)"), row("claude-opus-5-5-high", "Claude Opus 5.5 (High)", ["low", "medium", "high"])]);

    expect(folded.map((model) => model.label)).toEqual(["Claude Opus 5.5 (Low)", "Claude Opus 5.5"]);
});

// Every account lists 3.8 Flash only as its tiered id, which the bare id resolves to: two rows, one model.
test("folds a bare family into the tiered row that takes its levels, which drops the qualifier", () => {
    const folded = foldLevels([row("gemini-3.8-flash", "Gemini 3.8 Flash"), row("gemini-3.8-flash-tiered", "Gemini 3.8 Flash (Tiered)", ["low", "medium", "high"])]);

    expect(folded.map((model) => [model.id, model.label, model.foldedInto])).toEqual([
        ["gemini-3.8-flash", "Gemini 3.8 Flash", "gemini-3.8-flash-tiered"],
        ["gemini-3.8-flash-tiered", "Gemini 3.8 Flash", undefined],
    ]);
});

test("leaves a scaled row with nothing to fold, a level its scale lacks, and a family two scaled rows claim alone", () => {
    const alone = row("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)", ["medium"]);
    const folded = foldLevels([
        alone,
        // The scale stops at high, so xhigh is no level of it.
        row("gemini-4-carbon-xhigh", "Gemini 4 Carbon (XHigh)"),
        row("gemini-4-carbon-high", "Gemini 4 Carbon (High)", ["low", "medium", "high"]),
        row("gemini-9-twin-low", "Gemini 9 Twin (Low)", ["low"]),
        row("gemini-9-twin-high", "Gemini 9 Twin (High)", ["high"]),
        row("gemini-9-twin-medium", "Gemini 9 Twin (Medium)"),
    ]);

    expect(folded[0]).toEqual(alone);
    expect(folded.map((model) => model.foldedInto)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
    // Nothing folded into it, so it keeps its level.
    expect(folded[2]?.label).toBe("Gemini 4 Carbon (High)");
});
