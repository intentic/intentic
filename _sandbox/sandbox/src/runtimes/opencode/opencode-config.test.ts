import { OPENCODE_GEMINI_PROVIDER } from "@intentic/sandbox-contract/models/provider-specs";
import { geminiProviderConfig, SERVER_PERMISSIONS, variantOf, xaiProviderConfig } from "./opencode-config.js";

const GEMINI = { baseUrl: "http://127.0.0.1:8789/", token: "local", models: async () => [] };

// OpenCode reads the last rule that matches. A shell command allowed or denied here never reaches the owner's rulebook,
// and a blanket allow would come after the plan agent's own denial of edits and win.
test("the server's rules leave every shell command to the rulebook, and say nothing that re-allows an edit", () => {
    const speaking = (action: string) => SERVER_PERMISSIONS.filter((rule) => [action, "*"].includes(rule.action));

    expect(speaking("shell").at(-1)).toEqual({ action: "shell", resource: "*", effect: "ask" });
    expect(speaking("edit")).toEqual([]);
});

// xAI stores requests and responses server-side unless each call opts out, a model OpenCode's catalog lacks would run
// without tools unless declared with them, and only the Grok 3 Mini line takes a reasoning effort.
test("every xAI model opts out of server-side storage and takes tools, its requests through the privacy shield's gateway", () => {
    const plain = { body: { store: false }, capabilities: { tools: true } };
    const variants = [
        { id: "low", settings: { reasoningEffort: "low" } },
        { id: "high", settings: { reasoningEffort: "high" } },
    ];

    expect(xaiProviderConfig(["grok-4", "grok-3-mini-fast"], "http://127.0.0.1:9000/grok")).toStrictEqual({
        xai: { settings: { baseURL: "http://127.0.0.1:9000/grok" }, models: { "grok-4": plain, "grok-3-mini-fast": { ...plain, variants } } },
    });
    expect(xaiProviderConfig(["grok-4"], undefined)).toStrictEqual({ xai: { models: { "grok-4": plain } } });
});

// OpenCode has no catalog row for this provider: a modality left out strips the screenshot from the request, and a
// window left out reads as 200k, which had a 1M-window session compact every few steps (bucket-h64c, 2026-12-14).
test("each Google model is declared with the modalities, limits and reasoning tiers published for it, and nothing it was not", () => {
    const config = geminiProviderConfig(GEMINI, [
        { id: "full", inputModalities: ["text", "image"], contextWindow: 1_048_576, outputLimit: 262_144, efforts: ["low", "high"] },
        { id: "half", inputModalities: ["text"], contextWindow: 1_048_576, efforts: [] },
        { id: "bare", inputModalities: ["text"] },
    ]);
    const text = { tools: true, input: ["text"], output: ["text"] };

    expect(config[OPENCODE_GEMINI_PROVIDER]?.settings).toMatchObject({ baseURL: "http://127.0.0.1:8789/v1", apiKey: "local" });
    expect(config[OPENCODE_GEMINI_PROVIDER]?.models).toStrictEqual({
        full: {
            name: "full",
            capabilities: { ...text, input: ["text", "image"] },
            limit: { context: 1_048_576, output: 262_144 },
            variants: [
                { id: "low", body: { reasoning_effort: "low" } },
                { id: "high", body: { reasoning_effort: "high" } },
            ],
        },
        half: { name: "half", capabilities: text, limit: { context: 1_048_576 } },
        bare: { name: "bare", capabilities: text },
    });
    // A catalog read that failed costs Google its provider, not Grok its runtime: one opencode serve is both.
    expect(geminiProviderConfig(GEMINI, [])).toStrictEqual({});
});

// OpenCode refuses a variant the model lacks as an unroutable model, so an effort the model has no tier for names none.
test.each([
    ["xai", "grok-3-mini", "high", "high"],
    ["xai", "grok-3-mini", "medium", undefined],
    ["xai", "grok-4", "high", undefined],
    ["xai", "grok-3-mini", undefined, undefined],
    [OPENCODE_GEMINI_PROVIDER, "gemini-pro-agent", "medium", "medium"],
    ["nobody", "grok-3-mini", "high", undefined],
])("on %s's %s, the effort %s names the variant %s", (provider, model, effort, variant) => {
    const providers = {
        ...xaiProviderConfig(["grok-3-mini", "grok-4"], undefined),
        ...geminiProviderConfig(GEMINI, [{ id: "gemini-pro-agent", inputModalities: ["text"], efforts: ["low", "medium", "high"] }]),
    };

    expect(variantOf(providers, provider, model, effort)).toBe(variant);
});
