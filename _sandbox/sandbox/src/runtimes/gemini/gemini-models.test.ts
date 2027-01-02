import { discoverGeminiModels, foldLevels, type GeminiModel } from "./gemini-models.js";

const jsonResponse = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const fetchOf = (answer: (url: string, init: Parameters<typeof fetch>[1]) => Response | Promise<Response>): typeof fetch =>
    Object.assign(async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => answer(String(url), init), { preconnect: () => undefined });

// What discovery reads off a translator answering its two lists: /v1/models (which channel each id belongs to) and
// /v1beta/models (Google's own names, modalities and token limits, malformed ones included).
const discovered = (models: readonly { id: string; owned_by: string }[], published: readonly unknown[] = [], efforts: Parameters<typeof discoverGeminiModels>[3] = async () => new Map()) =>
    discoverGeminiModels(
        // Its trailing slash is normalized away.
        "http://127.0.0.1:8788/",
        "local-bearer",
        fetchOf((url, init) => {
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer local-bearer");
            if (url === "http://127.0.0.1:8788/v1beta/models") {
                return jsonResponse({ models: published });
            }
            expect(url).toBe("http://127.0.0.1:8788/v1/models");
            return jsonResponse({ data: models });
        }),
        efforts,
    );
const google = (...ids: string[]) => ids.map((id) => ({ id, owned_by: "antigravity" }));

test("keeps every chat model the Google channel vends, Claude and GPT-OSS included, and nothing else", async () => {
    const models = await discovered(
        [
            ...google("gemini-pro-agent", "claude-opus-4-6-thinking", "gpt-oss-120b-medium"),
            // Another channel's, a credential-pinned route, a media model, and Antigravity's background safety classifier.
            { id: "gpt-5.6-sol", owned_by: "openai" },
            ...google("ic-036f37a3ae/gemini-pro-agent", "gemini-3.1-flash-image", "gemini-4-hydrogen-sonar"),
            // A 16k tab-completion model, which an agent turn's opening prompt alone outgrows.
            ...google("tab_flash_lite_preview"),
        ],
        [{ name: "models/tab_flash_lite_preview", inputTokenLimit: 16_384, outputTokenLimit: 4_096 }],
    );

    expect(models?.map((model) => model.id)).toEqual(["gemini-pro-agent", "claude-opus-4-6-thinking", "gpt-oss-120b-medium"]);
});

// OpenCode takes a model it is not told of for text-only with a 200k window: images were stripped from the request, and
// 1M-window sessions compacted at 170k every few steps (bucket-h64c, 2026-12-14).
test("carries each model's published name, modalities and token limits, and assumes only what is safe where one is missing or malformed", async () => {
    const models = await discovered(google("gemini-pro-agent", "gpt-oss-120b-medium", "gemini-3-flash", "gemini-4-argon"), [
        null,
        { name: 123 },
        // An unknown modality is dropped, not passed through: one bad word fails the whole runtime's boot.
        { name: "models/gemini-pro-agent", displayName: "Gemini 3.1 Pro (High)", supportedInputModalities: ["text", "image", "3d", 123], inputTokenLimit: 1_048_576, outputTokenLimit: 262_144 },
        { name: "models/gpt-oss-120b-medium", displayName: 123, supportedInputModalities: ["text"], inputTokenLimit: "lots", outputTokenLimit: -1 },
        // A name that only repeats the id is no name.
        { name: "models/gemini-4-argon", displayName: "gemini-4-argon" },
    ]);

    expect(models).toEqual([
        { id: "gemini-pro-agent", label: "Gemini 3.1 Pro (High)", inputModalities: ["text", "image"], contextWindow: 1_048_576, outputLimit: 262_144 },
        { id: "gpt-oss-120b-medium", label: "GPT OSS 120b Medium", inputModalities: ["text"] },
        { id: "gemini-3-flash", label: "Gemini 3 Flash", inputModalities: ["text", "image"] },
        { id: "gemini-4-argon", label: "Gemini 4 Argon", inputModalities: ["text", "image"] },
    ]);
});

test("an advertisement that cannot be read is unknown, not an authoritative empty catalog", async () => {
    const read = (response: () => Response) => discoverGeminiModels("http://127.0.0.1:8788", "local-bearer", fetchOf(response), async () => new Map());

    expect(await discovered([])).toEqual([]);
    expect(await read(() => jsonResponse({ error: "unauthorized" }, 401))).toBeUndefined();
    for (const body of [{ data: {} }, {}, { data: [null] }, { data: [{ owned_by: "antigravity" }] }]) {
        expect(await read(() => jsonResponse(body))).toBeUndefined();
    }
});

// The translator's management catalog is the one place a Google model's thinking scale is published.
test("carries the reasoning tiers a model's thinking scale names, and an unread scale costs the efforts alone", async () => {
    const efforts = async (scales: Parameters<typeof discoverGeminiModels>[3]) =>
        (await discovered(google("gemini-pro-agent", "gpt-oss-120b-medium"), [], scales))?.map((model) => [model.id, model.efforts]);

    expect(
        await efforts(
            async () =>
                new Map([
                    ["gemini-pro-agent", ["high", "auto", "low"]],
                    ["gpt-oss-120b-medium", ["dynamic"]],
                ]),
        ),
    ).toEqual([
        ["gemini-pro-agent", ["low", "high"]],
        ["gpt-oss-120b-medium", undefined],
    ]);
    expect(await efforts(() => Promise.reject(new Error("management API refused")))).toEqual([
        ["gemini-pro-agent", undefined],
        ["gpt-oss-120b-medium", undefined],
    ]);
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

// Every account lists 3.8 Flash only as its tiered id, which the bare id resolves to: two rows, one model.
test("folds a bare family into the tiered row that takes its levels, which drops the qualifier", () => {
    const folded = foldLevels([row("gemini-3.8-flash", "Gemini 3.8 Flash"), row("gemini-3.8-flash-tiered", "Gemini 3.8 Flash (Tiered)", ["low", "medium", "high"])]);

    expect(folded.map((model) => [model.id, model.label, model.foldedInto])).toEqual([
        ["gemini-3.8-flash", "Gemini 3.8 Flash", "gemini-3.8-flash-tiered"],
        ["gemini-3.8-flash-tiered", "Gemini 3.8 Flash", undefined],
    ]);
});

// Some translator versions list every level and publish no scale: the levels listed are the scale.
test("infers a family's scale from its level ids, on the bare id, else on its strongest ordinary level", () => {
    const folded = foldLevels([
        row("gemini-4-neon-high", "Gemini 4 Neon (High)"),
        row("gemini-4-neon", "Gemini 4 Neon"),
        row("gemini-4-neon-low", "Gemini 4 Neon (Low)"),
        row("gemini-4-argon-low", "Gemini 4 Argon (Low)"),
        row("gemini-4-argon-tiered-high", "Gemini 4 Argon (High)"),
        row("gemini-4-argon-high", "Gemini 4 Argon (High)"),
        // One level is no scale.
        row("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"),
    ]);

    expect(folded.map((model) => [model.id, model.label, model.efforts, model.foldedInto])).toEqual([
        ["gemini-4-neon-high", "Gemini 4 Neon (High)", undefined, "gemini-4-neon"],
        ["gemini-4-neon", "Gemini 4 Neon", ["low", "high"], undefined],
        ["gemini-4-neon-low", "Gemini 4 Neon (Low)", undefined, "gemini-4-neon"],
        ["gemini-4-argon-low", "Gemini 4 Argon (Low)", undefined, "gemini-4-argon-high"],
        ["gemini-4-argon-tiered-high", "Gemini 4 Argon (High)", undefined, "gemini-4-argon-high"],
        ["gemini-4-argon-high", "Gemini 4 Argon", ["low", "high"], undefined],
        ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)", undefined, undefined],
    ]);
});

test("folds single-level variants and duplicate full-scale rows into one head per family", () => {
    const folded = foldLevels([
        row("claude-opus-5-5-high", "Claude Opus 5.5 (High)", ["low", "medium", "high"]),
        row("claude-opus-5-5-low", "Claude Opus 5.5 (Low)", ["low"]),
        row("claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)", ["medium"]),
        row("gemini-3.8-flash", "Gemini 3.8 Flash", ["low", "medium", "high"]),
        row("gemini-3.8-flash-tiered", "Gemini 3.8 Flash (Tiered)", ["low", "medium", "high"]),
        row("gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]),
        row("gemini-4-carbon-high", "Gemini 4 Carbon", ["low", "medium", "high"]),
        row("gemini-4-carbon-low", "Gemini Carbon (Low)", ["low"]),
        row("gemini-4-carbon-medium", "Gemini Carbon (Medium)", ["medium"]),
        row("gemini-4-neon", "Gemini Neon", ["low", "medium", "high", "xhigh"]),
        row("gemini-4-neon-high", "Gemini Neon (High)", ["high"]),
        row("gemini-4-neon-low", "Gemini Neon (Low)", ["low"]),
        row("gemini-4-neon-medium", "Gemini Neon (Medium)", ["medium"]),
        row("gemini-4-neon-xhigh", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]),
        row("gemini-helium", "Gemini Helium", ["low", "medium", "high", "xhigh"]),
        row("gemini-helium-tiered-high", "Gemini Helium (High)", ["high"]),
        row("gemini-helium-tiered-xhigh", "Gemini Helium (XHigh)", ["xhigh"]),
        row("gemini-helium-xhigh", "Gemini Helium (XHigh)", ["xhigh"]),
        // Unrelated model names remain untouched.
        row("gemini-pro-orchestrator-g1-pro", "Gemini Pro Orchestrator G1 Pro"),
        row("gemini-pro-orchestrator-neon", "Orchestrator (Neon)", ["xhigh"]),
    ]);

    expect(folded.map((model) => [model.id, model.label, model.foldedInto])).toEqual([
        ["claude-opus-5-5-high", "Claude Opus 5.5", undefined],
        ["claude-opus-5-5-low", "Claude Opus 5.5 (Low)", "claude-opus-5-5-high"],
        ["claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)", "claude-opus-5-5-high"],
        ["gemini-3.8-flash", "Gemini 3.8 Flash", undefined],
        ["gemini-3.8-flash-tiered", "Gemini 3.8 Flash (Tiered)", "gemini-3.8-flash"],
        ["gemini-4-carbon", "Gemini 4 Carbon", undefined],
        ["gemini-4-carbon-high", "Gemini 4 Carbon", "gemini-4-carbon"],
        ["gemini-4-carbon-low", "Gemini Carbon (Low)", "gemini-4-carbon"],
        ["gemini-4-carbon-medium", "Gemini Carbon (Medium)", "gemini-4-carbon"],
        ["gemini-4-neon", "Gemini Neon", undefined],
        ["gemini-4-neon-high", "Gemini Neon (High)", "gemini-4-neon"],
        ["gemini-4-neon-low", "Gemini Neon (Low)", "gemini-4-neon"],
        ["gemini-4-neon-medium", "Gemini Neon (Medium)", "gemini-4-neon"],
        ["gemini-4-neon-xhigh", "Gemini 4 Neon", "gemini-4-neon"],
        ["gemini-helium", "Gemini Helium", undefined],
        ["gemini-helium-tiered-high", "Gemini Helium (High)", "gemini-helium"],
        ["gemini-helium-tiered-xhigh", "Gemini Helium (XHigh)", "gemini-helium"],
        ["gemini-helium-xhigh", "Gemini Helium (XHigh)", "gemini-helium"],
        ["gemini-pro-orchestrator-g1-pro", "Gemini Pro Orchestrator G1 Pro", undefined],
        ["gemini-pro-orchestrator-neon", "Orchestrator (Neon)", undefined],
    ]);
});

test("leaves a scaled row with nothing to fold, a level its scale lacks, conflicting multi-level scales, and single-effort bare rows alone", () => {
    const alone = row("gpt-oss-120b-medium", "GPT-OSS 120B (Medium)", ["medium"]);
    const folded = foldLevels([
        alone,
        // The scale stops at high, so xhigh is no level of it.
        row("gemini-4-carbon-xhigh", "Gemini 4 Carbon (XHigh)"),
        row("gemini-4-carbon-high", "Gemini 4 Carbon (High)", ["low", "medium", "high"]),
        row("gemini-9-twin-low", "Gemini 9 Twin (Low)", ["low"]),
        row("gemini-9-twin-high", "Gemini 9 Twin (High)", ["high"]),
        row("gemini-9-twin-medium", "Gemini 9 Twin (Medium)"),
        // Two multi-level rows with different scales are ambiguous.
        row("gemini-9-split-low", "Gemini 9 Split (Low)", ["low", "medium"]),
        row("gemini-9-split-high", "Gemini 9 Split (High)", ["high", "xhigh"]),
        row("gemini-9-split-medium", "Gemini 9 Split (Medium)"),
        // A bare row advertising a single fixed effort does not describe a level suffix and stays separate.
        row("gemini-9-fixed", "Gemini 9 Fixed", ["high"]),
        row("gemini-9-fixed-high", "Gemini 9 Fixed (High)", ["low", "high"]),
        // A single-level row whose effort disagrees with its suffix stays separate too.
        row("gemini-9-odd-low", "Gemini 9 Odd (Low)", ["high"]),
        row("gemini-9-odd-high", "Gemini 9 Odd (High)", ["low", "high"]),
    ]);

    expect(folded[0]).toEqual(alone);
    expect(folded.map((model) => model.foldedInto)).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
    // Nothing folded into it, so it keeps its level.
    expect(folded[2]?.label).toBe("Gemini 4 Carbon (High)");
});
