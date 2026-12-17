import type { AccountUsage, UsageWindow, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { namedPeriod, sameAllowance, sameGates, windowPeriod, wordsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { z } from "zod";
import { clampPercent, resetFromIso, statedPeriod } from "../payload.js";

// Whether a quota-summary bucket measures the same pool as a per-model weekly view: either the exact same allowance
// (family and period), or the same family where the summary stated no period at all. A 5-hour summary bucket (`3p-5h`)
// is a separate short window and must neither be compared against nor suppress the weekly per-model reading.
export const sameGooglePool = (summaryWindow: UsageWindow, perModelPool: UsageWindow): boolean =>
    sameAllowance(summaryWindow, perModelPool) || (sameGates(summaryWindow.gates, perModelPool.gates) && windowPeriod(summaryWindow) === undefined);

// Which models a Google pool gates, and the pools Google's per-model view (`fetchAvailableModels`) reads as. The quota
// summary itself is parsed in translator-usage.ts.

// Gates come from words in the group/bucket names: `gemini` gates gemini only, `claude`/`gpt`/`3p`/etc gate the other
// family, and an unrecognized name gates everything rather than being ignored.
const GEMINI_WORDS = new Set(["gemini"]);
const THIRD_PARTY_WORDS = new Set(["claude", "gpt", "3p", "third", "party", "anthropic", "openai"]);
export const googleGates = (...names: (string | undefined)[]): WindowGates => {
    const words = new Set(names.flatMap((name) => (name === undefined ? [] : wordsOf(name))));
    if ([...GEMINI_WORDS].some((word) => words.has(word))) {
        return { models: ["gemini"] };
    }
    if ([...THIRD_PARTY_WORDS].some((word) => words.has(word))) {
        return { models: ["claude", "gpt"] };
    }
    return "all";
};

// How long a quota-summary bucket's window runs: its own `window` field where it sends one (`"weekly"`, 2026-10-19),
// else the period its id and name spell (`pro-five-hour`, "Weekly Limit"). Words either way, since Google states no
// figure: read here once, as the bucket is filed, rather than on every judgement (UsageWindow.periodSeconds).
export const googleBucketPeriod = (stated: string | undefined, bucketId: string, bucketName: string | undefined): { readonly periodSeconds?: number } =>
    statedPeriod((stated === undefined ? undefined : namedPeriod({ kind: stated }))?.seconds ?? namedPeriod({ kind: bucketId, label: bucketName })?.seconds);

// The model families Google meters apart, as googleGates names them. A model naming neither (the editor's tab
// completion, an internal chat model) is no pool a turn here spends.
export const GOOGLE_THIRD_PARTY_GATES = googleGates("claude");
const GEMINI = { key: "gemini", label: "Gemini models", gates: googleGates("gemini") } as const;
const GOOGLE_FAMILIES = [
    GEMINI,
    { key: "3p", label: "Claude and GPT models", gates: GOOGLE_THIRD_PARTY_GATES },
] as const;

type GoogleFamily = (typeof GOOGLE_FAMILIES)[number];

// Disabled rows advertise paid models in the picker. They can appear on an account whose quota summary still lists
// third-party windows. Malformed rows leave access unknown.
export const GoogleModelsSchema = z.object({
    models: z.record(
        z.string(),
        z
            .object({
                disabled: z.boolean().optional(),
                quotaInfo: z.object({ remainingFraction: z.number().optional(), resetTime: z.string().optional() }).optional().catch(undefined),
            })
            .optional()
            .catch(undefined),
    ),
});
export type GoogleModels = z.infer<typeof GoogleModelsSchema>;

export const isThirdPartyGooglePool = (window: UsageWindow): boolean => sameGates(window.gates, GOOGLE_THIRD_PARTY_GATES);

export const thirdPartyGoogleAccess = ({ models }: GoogleModels): boolean | undefined => {
    const listed = Object.entries(models);
    const thirdParty = listed
        .filter(([id]) => sameGates(googleGates(id), GOOGLE_THIRD_PARTY_GATES))
        .map(([, model]) => model);
    if (thirdParty.some((model) => model !== undefined && model.disabled !== true)) {
        return true;
    }
    if (thirdParty.length > 0) {
        return thirdParty.every((model) => model?.disabled === true) ? false : undefined;
    }
    // A readable Gemini-only catalog can also omit third-party rows entirely.
    return listed.some(([id, model]) => model?.quotaInfo !== undefined && model.disabled !== true && sameGates(googleGates(id), GEMINI.gates))
        ? false
        : undefined;
};

// How long a per-model reading's window runs. The view states no length, but it reads the weekly allowance: Claude's
// `resetTime` there is the instant the summary's `3p-weekly` bucket resets (drift/answers, 2026-10-19), and an untouched
// family resets exactly seven days after it is read (32 accounts, 2026-11-22). Stated so a family read here and the same
// family read off the summary on another account are one allowance to whatever sums them (chatCapacity.ts pooledPools):
// unstated, four fresh accounts read this way drew a second "Claude and GPT models" lane at 100% left beside the
// summary's weekly one at 0% for the other 28.
const MODEL_VIEW_PERIOD_S = 7 * 86_400;

// The family's pool, read off its fullest model: every pool of a family gates the whole family (googleGates), so only
// the fullest could ever bind.
const familyPool = (models: GoogleModels["models"], family: GoogleFamily): UsageWindow | undefined => {
    let fullest: { remaining: number; resetsAt: number | undefined } | undefined;
    for (const [id, model] of Object.entries(models)) {
        const quotaInfo = model?.quotaInfo;
        if (quotaInfo === undefined || model?.disabled === true || !sameGates(googleGates(id), family.gates)) {
            continue;
        }
        const resetsAt = resetFromIso(quotaInfo.resetTime);
        // Proto3 JSON drops a zero, so a metered model (one with a reset) naming no fraction has none left: Claude reads
        // `{ resetTime }` alone exactly while the summary's own bucket for it says `remainingFraction: 0`.
        const remaining = quotaInfo.remainingFraction ?? (resetsAt === undefined ? undefined : 0);
        if (remaining !== undefined && (fullest === undefined || remaining < fullest.remaining)) {
            fullest = { remaining, resetsAt };
        }
    }
    if (fullest === undefined) {
        return undefined;
    }
    const pool: UsageWindow = {
        kind: `google:models:${family.key}`,
        label: family.label,
        utilization: clampPercent((1 - fullest.remaining) * 100),
        ...statedPeriod(MODEL_VIEW_PERIOD_S),
        gates: family.gates,
    };
    return fullest.resetsAt === undefined ? pool : { ...pool, resetsAt: fullest.resetsAt };
};

// Each enabled model's `quotaInfo` fills in a family the quota summary leaves out.
export const googleModelsUsage = (models: GoogleModels, measuredAt: number = Date.now()): AccountUsage | undefined => {
    const windows = GOOGLE_FAMILIES.flatMap((family) => familyPool(models.models, family) ?? []);
    return windows.length === 0 ? undefined : { windows, measuredAt };
};
