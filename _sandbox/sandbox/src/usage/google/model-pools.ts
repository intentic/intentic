import type { AccountUsage, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    allowanceGroups,
    gatesModel,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    type MeterSpec,
    namedPeriod,
    sameGates,
    wordsOf,
} from "@intentic/sandbox-contract/models/plan-pools";
import { z } from "zod";
import { clampPercent, resetFromIso, statedPeriod } from "../payload.js";

// Which models a Google pool gates, and the allowance groups Google's per-model view (`fetchAvailableModels`) reads as.
// The quota summary itself is parsed in translator-usage.ts.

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
export const GEMINI_GROUP: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: googleGates("gemini") };
export const THIRD_PARTY_GROUP: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: "Claude and GPT models", gates: GOOGLE_THIRD_PARTY_GATES };
const GOOGLE_FAMILIES: readonly GroupSpec[] = [GEMINI_GROUP, THIRD_PARTY_GROUP];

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
    // Keyed by the retired id, each naming what replaces it.
    deprecatedModelIds: z.record(z.string(), z.unknown()).optional().catch(undefined),
});
export type GoogleModels = z.infer<typeof GoogleModelsSchema>;

/**
 * Whether Google meters this model in one of its families, so a reading with no window for it is missing one. The editor's
 * tab completion (`tab_flash_lite_preview`) and early-access codenames (`paper-volcano-eap`) name neither family. Counted
 * as models of unknown room until 2026-12-24, they kept every Google account with its Gemini week spent reading as one a
 * turn might still run on.
 */
export const metersGoogleModel = (id: string): boolean => googleGates(id) !== "all";

/** The models Google lists as retired (`deprecatedModelIds`), which the translator goes on listing. */
export const retiredGoogleModels = ({ deprecatedModelIds }: GoogleModels): string[] => Object.keys(deprecatedModelIds ?? {}).toSorted();

// A paid-only model can share a quota with free ones. Google sometimes advertises it under "<id>-disabled".
// An enabled row for the actual id takes precedence over that advertisement.
export const disabledGoogleModels = ({ models }: GoogleModels): string[] => {
    const disabled = new Set<string>();
    for (const [id, model] of Object.entries(models)) {
        if (model?.disabled === true) {
            const bare = id.replace(/-disabled$/u, "");
            if (models[bare] === undefined || models[bare].disabled === true) {
                disabled.add(bare);
            }
        }
    }
    return [...disabled].toSorted();
};

export const isThirdPartyGooglePool = (gates: WindowGates): boolean => sameGates(gates, GOOGLE_THIRD_PARTY_GATES);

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
    return listed.some(([id, model]) => model?.quotaInfo !== undefined && model.disabled !== true && sameGates(googleGates(id), GEMINI_GROUP.gates))
        ? false
        : undefined;
};

// The lengths Google's quota system meters by, in seconds: 5 hours (`3p-5h`, and the 5h-cycle Gemini allowance) and
// 7 days (`3p-weekly`, `gemini-weekly`). `fetchAvailableModels` states no length; resolve it honestly from the reset
// distance without inventing a 7-day guess (2026-12-17: a Gemini allowance renewing every 5h was drawn as `wk`).
const GOOGLE_PERIODS = [5 * 3_600, 7 * 86_400] as const;
const PERIOD_SLACK_S = 2 * 60;

// Resolves a per-model window's periodSeconds from its remaining fraction and reset distance against GOOGLE_PERIODS:
// (a) an untouched family (remaining === 1) opens its window on read, so a reset at `period ± 2 min` proves that period
//     (32 accounts read 7d out on 2026-11-22; a 5h-cycle Gemini account reads 5h out);
// (b) otherwise every period long enough to hold `distance` (+2 min slack): only one candidate proves it (a reset 3 days
//     out can only be the week);
// (c) otherwise undefined (e.g. a touched pool resetting 59 min out could be 5h or 7d), leaving the id as the group id.
const resolveModelViewPeriod = (remaining: number, resetsAt: number | undefined, measuredAt: number): number | undefined => {
    if (resetsAt === undefined) {
        return undefined;
    }
    const distance = resetsAt - measuredAt / 1000;
    if (distance <= 0) {
        return undefined;
    }
    if (remaining === 1) {
        const openedOnRead = GOOGLE_PERIODS.filter((period) => Math.abs(distance - period) <= PERIOD_SLACK_S);
        if (openedOnRead.length === 1) {
            return openedOnRead[0];
        }
    }
    const candidates = GOOGLE_PERIODS.filter((period) => distance <= period + PERIOD_SLACK_S);
    return candidates.length === 1 ? candidates[0] : undefined;
};

// The family's pool, read off its fullest model: every pool of a family gates the whole family (googleGates), so only
// the fullest could ever bind.
const familyMeter = (models: GoogleModels["models"], family: GroupSpec, measuredAt: number, apart: readonly WindowGates[]): MeterSpec | undefined => {
    let fullest: { remaining: number; resetsAt: number | undefined } | undefined;
    for (const [id, model] of Object.entries(models)) {
        const quotaInfo = model?.quotaInfo;
        if (quotaInfo === undefined || model?.disabled === true || !sameGates(googleGates(id), family.gates) || apart.some((gates) => gatesModel(gates, { id }))) {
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
    const periodSeconds = resolveModelViewPeriod(fullest.remaining, fullest.resetsAt, measuredAt);
    return {
        group: family,
        ...(periodSeconds === undefined ? { label: family.label } : {}),
        utilization: clampPercent((1 - fullest.remaining) * 100),
        resetsAt: fullest.resetsAt,
        ...statedPeriod(periodSeconds),
    };
};

// Each enabled model's `quotaInfo` fills in a family the quota summary leaves out. `apart` is the models the summary meters
// on a pool of their own, whose figure is no reading of their family's.
export const googleModelsUsage = (models: GoogleModels, measuredAt: number = Date.now(), apart: readonly WindowGates[] = []): AccountUsage | undefined => {
    const meters = GOOGLE_FAMILIES.flatMap((family) => familyMeter(models.models, family, measuredAt, apart) ?? []);
    return meters.length === 0 ? undefined : { groups: allowanceGroups(meters), measuredAt };
};
