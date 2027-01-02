import { z } from "zod";
import { legacyUsage } from "../../models/allowances/flat-readings.js";

/* WHAT AN ACCOUNT IS ALLOWED, AS ITS PROVIDER METERS IT. One shape for every provider: a native account and a routed
   subscription differ in who holds the credential, never in what a reading is.

   An account holds allowance groups. A group is one set of models a provider meters together (Claude's plan, Google's
   "Claude and GPT models" and "Gemini models", a Codex feature that binds nothing). Each group holds windows: one meter
   each, over a stated length (a week, five hours), and each window sits inside the one it spends into (`within`), so a
   five-hour session is inside its week and a model's weekly slice inside the plan's week. A turn on a model spends every
   window whose `gates` name it, at every depth.

   The reader that parsed the provider's answer states all of it once: which group a window is in, its id, its length
   where the answer says one, the models it gates and where it nests. Until 2026-12-17 a reading was one flat list of
   pools keyed by each endpoint's own word, and every judgement and every surface worked the rest out again from labels
   (a week read off "weekly", nesting off lengths, one allowance read under two keys as two); a reader with no length
   to state was made to state one, and a Gemini allowance renewing every five hours was drawn as a week. */

// Which models a window gates, decided once by the reader that parsed it.
// all: every model on this plan spends it.
// none: nothing spends it; still shown, never binding.
// { models }: scoped to models matching these names (whole-word match against id and label).
export const WindowGatesSchema = z.union([z.literal("all"), z.literal("none"), z.object({ models: z.array(z.string().min(1)).min(1) })]);
export type WindowGates = z.infer<typeof WindowGatesSchema>;

export const UsageWindowSchema = z.object({
    id: z
        .string()
        .min(1)
        .describe(
            "Which window this is, the same on every reading of the account and on every endpoint that reads it: `plan:7d`, `plan:5h`, `plan:7d:opus`, `3p:5h`, `gemini:7d`. Unique within the account; accounts on the same plan share ids.",
        ),
    label: z.string().optional().describe("The provider's own name for it, where it gave one."),
    utilization: z.number().describe("How much of it is used, 0 to 100."),
    resetsAt: z.number().optional().describe("When it resets, in epoch seconds."),
    periodSeconds: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "How long the window runs, in seconds, where the provider's answer says: 18000 for five hours, 604800 for a week. Absent where it says nothing: never guessed.",
        ),
    runsOutAt: z
        .number()
        .optional()
        .describe(
            "When it would run dry at the pace the account has been spending it, in epoch seconds: the sandbox's estimate as of the reading, off by hours on a week. Absent where the window lasts to its reset, or where it has not been watched long enough to have a pace.",
        ),
    gates: WindowGatesSchema.describe("Which models spend it: its group's models, or fewer."),
    within: z
        .string()
        .optional()
        .describe(
            "The id of the window in the same group this one spends into: a five-hour session is within its week. A turn spending this window spends that one too. Absent at the top of its group.",
        ),
    rounded: z
        .boolean()
        .optional()
        .describe(
            "The provider rounds this figure to a whole percent (Anthropic does), so a reading of 100 may be 99.5 and the window can still serve. Such a window reads as at the line, not spent: only the provider's refusal proves it empty.",
        ),
    lapsedAt: z
        .number()
        .optional()
        .describe(
            "When the window this was last read in closed, in epoch seconds, while nothing has read it since. Its `utilization` is then 0, the floor every new window starts from, not a measurement, and `resetsAt` is absent because the next reset is unknown.",
        ),
    missingSince: z
        .number()
        .optional()
        .describe(
            "When the provider stopped reporting this window, in epoch seconds: a later reading of the account named every other window but not this one. Its figure is the last one read, still a valid floor until its window closes, and it is dropped once it has.",
        ),
});
export type UsageWindow = z.infer<typeof UsageWindowSchema>;

export const AllowanceGroupSchema = z.object({
    id: z
        .string()
        .min(1)
        .describe("Which group this is, the same on every reading: `plan` for an allowance every model spends, `3p` and `gemini` for Google's families."),
    label: z.string().optional().describe("The provider's name for the models it meters (\"Claude and GPT models\"). Absent for a plan's whole allowance."),
    gates: WindowGatesSchema.describe("The models the group meters. Each of its windows gates these, or fewer."),
    windows: z.array(UsageWindowSchema).describe("Its windows, longest first, each naming the one it sits `within`."),
});
export type AllowanceGroup = z.infer<typeof AllowanceGroupSchema>;

// A failed re-read, whatever the cause: a 429 park, a 403 asking for verification, a 5xx, a timeout. Recorded as the fact
// "the last attempt failed", never inferred from a list of known failure kinds, so a surface that dates readings by
// age can leave out every reading that cannot move, including one whose failure nobody has seen before.
export const UsageUnreadSchema = z.object({
    since: z.number().describe("When re-reading this account first failed, in milliseconds. It has failed on every attempt since."),
    reason: z
        .string()
        .describe(
            'Why, in the provider\'s own words where it gave some ("Verify your account to continue."). Short enough to print; never a pasted response body.',
        ),
});
export type UsageUnread = z.infer<typeof UsageUnreadSchema>;

// A turn answered against a reading that said its model could not run: the provider's own word that the reading is wrong.
export const UsageContradictionSchema = z.object({
    at: z.number().describe("When the turn was answered, in milliseconds."),
    model: z.string().describe("The model the answered turn ran on."),
});
export type UsageContradiction = z.infer<typeof UsageContradictionSchema>;

const accountFacts = {
    measuredAt: z.number(),
    freeTier: z.boolean().optional().describe("Whether the provider serves this account on its free tier. Absent when the tier is unknown."),
    unavailableModels: WindowGatesSchema.optional().describe("Models explicitly disabled for this account. `none` clears an earlier restriction."),
    disabledModels: z.array(z.string()).optional().describe("Exact model ids disabled on this account even when the rest of their family is available."),
    retiredModels: z
        .array(z.string())
        .optional()
        .describe(
            "Models the provider lists as retired, by exact id, though the account's model list may still name them. None can run a turn, and a refusal of one is no allowance of the account's. Absent: none, or the provider does not say.",
        ),
    unread: UsageUnreadSchema.optional().describe(
        "Present while re-reading this account keeps failing: these windows are the last reading that succeeded, and `measuredAt` will not move until a read succeeds again.",
    ),
    uncovered: z
        .array(z.string())
        .optional()
        .describe(
            "Models this account serves that no window in this reading gates, by id: the provider published no allowance for them, so their room is unknown, never assumed spent. Absent when every model is covered or the account's models are not known.",
        ),
    contradicted: UsageContradictionSchema.optional().describe(
        "A turn on `model` was answered after this reading said every window it spends was empty, so the reading is wrong about that model: those windows read as at the line, not spent, until a new reading replaces this one.",
    ),
    paidCredits: z.boolean().optional().describe("Paid credits behind a spent plan (ChatGPT): never room; spent only if the owner chooses."),
};

// Which window binds can change between turns. Measurements use epoch milliseconds and window timestamps use seconds.
export const AccountUsageSchema = z.object({
    groups: z.array(AllowanceGroupSchema).describe("The account's allowance groups, each with its windows."),
    ...accountFacts,
});
export type AccountUsage = z.infer<typeof AccountUsageSchema>;

// What a daemon or runner released before allowance groups sends: one flat list of pools, each keyed by its endpoint's own
// word. Read on the wire only (the hosted editor is often newer than the sandbox it reads, and a runner on a device older
// than the daemon it streams to), converted on arrival (models/allowances/flat-readings.ts), never written. Kept exactly as
// released, descriptions and all: the runner door's far end still speaks it, and the contract-shrink check holds it to that.
export const LegacyUsageWindowSchema = z.object({
    kind: z.string(),
    label: z.string().optional(),
    utilization: z.number(), // 0-100
    resetsAt: z.number().optional(),
    periodSeconds: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "How long this pool's window runs, in seconds, where the provider's answer says: 18000 for a five-hour window, 604800 for a week. Absent where it says nothing, and then the length is read off the pool's name where that names one.",
        ),
    gates: WindowGatesSchema,
    rounded: z
        .boolean()
        .optional()
        .describe(
            "The provider rounds this figure to a whole percent (Anthropic does), so a reading of 100 may be 99.5 and the pool can still serve. Such a pool reads as at the line, not spent: only the provider's refusal proves it empty.",
        ),
    lapsedAt: z
        .number()
        .optional()
        .describe(
            "When the window this pool was last read in closed, in epoch seconds, while nothing has read the pool since. Its `utilization` is then 0, the floor every new window starts from, not a measurement, and `resetsAt` is absent because the next reset is unknown.",
        ),
    missingSince: z
        .number()
        .optional()
        .describe(
            "When the provider stopped reporting this pool, in epoch seconds: a later reading of the account named every other pool but not this one. Its figure is the last one read, still a valid floor until its window closes, and the pool is dropped once it has.",
        ),
});
export type LegacyUsageWindow = z.infer<typeof LegacyUsageWindowSchema>;
const LegacyAccountUsageSchema = z.object({ windows: z.array(LegacyUsageWindowSchema), ...accountFacts });
export type LegacyAccountUsage = z.infer<typeof LegacyAccountUsageSchema>;

/** An account's reading as it crosses the wire: this build's shape, or an older daemon's flat pools converted on arrival. */
export const AccountUsageWireSchema = z.codec(z.union([AccountUsageSchema, LegacyAccountUsageSchema]), AccountUsageSchema, {
    decode: (usage) => ("groups" in usage ? usage : legacyUsage(usage)),
    encode: (usage) => usage,
});
