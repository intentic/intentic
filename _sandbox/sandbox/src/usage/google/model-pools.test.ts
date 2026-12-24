import { GoogleModelsSchema, googleModelsUsage, metersGoogleModel, retiredGoogleModels, thirdPartyGoogleAccess } from "./model-pools.js";

// Google's per-model view as `fetchAvailableModels` answered it on 2026-10-19, trimmed to the fields a pool reads: every
// Gemini model shares one fraction, Claude and GPT-OSS carry a reset and no fraction (proto3 drops the zero), and the
// editor's own completion models are unmetered.
const PER_MODEL = {
    models: {
        "gemini-3.8-flash-tiered": { apiProvider: "API_PROVIDER_GOOGLE_GEMINI", quotaInfo: { remainingFraction: 0.4699792, resetTime: "2026-10-24T19:26:36Z" } },
        "gemini-3-flash": { displayName: "Gemini 3 Flash", quotaInfo: { remainingFraction: 0.4699792, resetTime: "2026-10-24T19:26:36Z" } },
        "claude-opus-4-6-thinking": { displayName: "Claude Opus 4.6 (Thinking)", quotaInfo: { resetTime: "2026-10-24T12:03:10Z" } },
        "gpt-oss-120b-medium": { displayName: "GPT-OSS 120B (Medium)", quotaInfo: { resetTime: "2026-10-24T12:03:10Z" } },
        tab_flash_lite_preview: { apiProvider: "API_PROVIDER_GOOGLE_GEMINI", quotaInfo: { remainingFraction: 1 } },
        chat_20706: { apiProvider: "API_PROVIDER_INTERNAL", quotaInfo: { remainingFraction: 1 } },
    },
    defaultAgentModelId: "claude-sonnet-4-6",
};

const MEASURED_AT = Date.parse("2026-10-19T12:03:10Z");
const read = (payload: unknown, measuredAt: number = MEASURED_AT) => {
    const parsed = GoogleModelsSchema.safeParse(payload);
    return parsed.success ? googleModelsUsage(parsed.data, measuredAt) : undefined;
};

test("a Gemini-only catalog establishes access, while empty and malformed catalogs leave it unknown", () => {
    const gemini = { "gemini-4-hydrogen-sonar": { quotaInfo: { remainingFraction: 1 } } };
    expect(thirdPartyGoogleAccess(GoogleModelsSchema.parse({ models: gemini }))).toBe(false);
    expect(thirdPartyGoogleAccess(GoogleModelsSchema.parse({ models: {} }))).toBeUndefined();
    expect(thirdPartyGoogleAccess(GoogleModelsSchema.parse({ models: { ...gemini, "claude-opus-5-5": "malformed" } }))).toBeUndefined();
});

test("reads one allowance group per model family off Google's per-model view, a missing fraction on a metered model as none left", () => {
    expect(read(PER_MODEL)).toEqual({
        measuredAt: MEASURED_AT,
        groups: [
            {
                id: "gemini",
                label: "Gemini models",
                gates: { models: ["gemini"] },
                windows: [
                    {
                        id: "gemini:7d",
                        label: "Gemini models",
                        utilization: (1 - 0.4699792) * 100,
                        resetsAt: Date.parse("2026-10-24T19:26:36Z") / 1000,
                        periodSeconds: 604_800,
                        gates: { models: ["gemini"] },
                    },
                ],
            },
            {
                id: "3p",
                label: "Claude and GPT models",
                gates: { models: ["claude", "gpt"] },
                windows: [
                    {
                        id: "3p:7d",
                        label: "Claude and GPT models",
                        utilization: 100,
                        resetsAt: Date.parse("2026-10-24T12:03:10Z") / 1000,
                        periodSeconds: 604_800,
                        gates: { models: ["claude", "gpt"] },
                    },
                ],
            },
        ],
    });
});

// 2026-12-17: per-model view states no length; resolve it honestly from the reset distance without a 7-day guess.
test("resolves per-model window length honestly: 7d at 3d out, 5h when untouched 5h out, unknown when touched 59m out", () => {
    const now = Date.parse("2026-12-17T12:00:00Z");
    const isoAt = (offsetSeconds: number): string => new Date(now + offsetSeconds * 1000).toISOString();

    const weekOnly = read({
        models: { "gemini-4": { quotaInfo: { remainingFraction: 0.4, resetTime: isoAt(3 * 86_400) } } },
    }, now);
    expect(weekOnly?.groups[0]?.windows[0]).toMatchObject({ id: "gemini:7d", periodSeconds: 604_800 });

    const fiveHourUntouched = read({
        models: { "gemini-4": { quotaInfo: { remainingFraction: 1, resetTime: isoAt(5 * 3_600 + 30) } } },
    }, now);
    expect(fiveHourUntouched?.groups[0]?.windows[0]).toMatchObject({ id: "gemini:5h", periodSeconds: 18_000, utilization: 0 });

    const sevenDayUntouched = read({
        models: { "gemini-4": { quotaInfo: { remainingFraction: 1, resetTime: isoAt(7 * 86_400 - 30) } } },
    }, now);
    expect(sevenDayUntouched?.groups[0]?.windows[0]).toMatchObject({ id: "gemini:7d", periodSeconds: 604_800, utilization: 0 });

    const ambiguousTouched = read({
        models: { "gemini-4": { quotaInfo: { remainingFraction: 0.7, resetTime: isoAt(59 * 60) } } },
    }, now);
    expect(ambiguousTouched?.groups[0]?.windows[0]).toEqual({
        id: "gemini",
        label: "Gemini models",
        utilization: (1 - 0.7) * 100,
        resetsAt: Math.floor(now / 1000) + 59 * 60,
        gates: { models: ["gemini"] },
    });
    expect(ambiguousTouched?.groups[0]?.windows[0]?.periodSeconds).toBeUndefined();
});

// Every pool of a family gates the whole family, so the fullest is the only one that can bind a turn.
test("a family split across pools reads as its fullest", () => {
    const usage = read(
        {
            models: {
                "gemini-pro": { quotaInfo: { remainingFraction: 0.2, resetTime: "2026-10-20T00:00:00Z" } },
                "gemini-flash": { quotaInfo: { remainingFraction: 0.9, resetTime: "2026-10-21T00:00:00Z" } },
            },
        },
        Date.parse("2026-10-19T12:00:00Z"),
    );
    expect(usage?.groups[0]?.windows).toEqual([
        expect.objectContaining({ id: "gemini:7d", utilization: 80, resetsAt: Date.parse("2026-10-20T00:00:00Z") / 1000 }),
    ]);
});

// A malformed quota costs that model, never reads as spent; a missing fraction with no reset says nothing either.
test("skips a model whose quota is malformed or unmetered, and answers nothing for a shape it cannot read", () => {
    expect(
        read({
            models: {
                "gemini-a": { quotaInfo: { remainingFraction: "lots", resetTime: "2026-10-20T00:00:00Z" } },
                "gemini-b": { quotaInfo: {} },
                "gemini-c": "not a model",
                "claude-x": {},
            },
        }),
    ).toBeUndefined();
    expect(read({ groups: [] })).toBeUndefined();
    expect(read("not a payload")).toBeUndefined();
});

// As answered on 2026-12-24: the retired model still stands in the account's list, and is an image model's codename.
test("reads the models Google lists as retired, and none off a shape it cannot read", () => {
    const deprecatedModelIds = { "paper-volcano-eap": { newModelId: "gemini-3.1-flash-image", oldModelEnum: "MODEL_PLACEHOLDER_M469" } };
    expect(retiredGoogleModels(GoogleModelsSchema.parse({ ...PER_MODEL, deprecatedModelIds }))).toEqual(["paper-volcano-eap"]);
    expect(retiredGoogleModels(GoogleModelsSchema.parse(PER_MODEL))).toEqual([]);
    expect(retiredGoogleModels(GoogleModelsSchema.parse({ ...PER_MODEL, deprecatedModelIds: "none" }))).toEqual([]);
});

test("only a model naming one of Google's families is metered", () => {
    const listed = ["gemini-4-hydrogen-xhigh", "claude-opus-5-5-high", "gpt-oss-120b-medium", "tab_flash_lite_preview", "tab_jump_flash_lite_preview", "paper-volcano-eap", "chat_20706"];
    expect(listed.filter(metersGoogleModel)).toEqual(["gemini-4-hydrogen-xhigh", "claude-opus-5-5-high", "gpt-oss-120b-medium"]);
});
