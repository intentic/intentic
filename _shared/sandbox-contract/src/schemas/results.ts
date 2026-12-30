import { z } from "zod";

// How a conversation turned out for the person who started it, and what a skill or a note did to that (2026-12-30).
// The owner's question of both is one: "if the results were better for user in the end as result of using the skill".
// So nothing here says whether the agent followed what it read, only what the person got.

/** What a person got from one conversation, as a model read it off what they asked, what came back and what they wrote after. */
export const CONVERSATION_RESULTS = ["right", "corrected", "failed", "unclear"] as const;
export const ConversationResultSchema = z
    .enum(CONVERSATION_RESULTS)
    .describe(
        "`right`: they got what they asked for and never had to correct it. `corrected`: they had to come back about something wrong, and it was put right. `failed`: they did not get it. `unclear`: nothing in it could turn out right or wrong.",
    );
export type ConversationResult = z.infer<typeof ConversationResultSchema>;

export const ResultTallySchema = z.object({
    judged: z.number().int().nonnegative().describe("Conversations whose result could be told."),
    right: z.number().int().nonnegative().describe("Of those, the ones that were right the first time."),
    failed: z.number().int().nonnegative().describe("Of those, the ones where the person did not get it. The rest were put right after they came back."),
});
export type ResultTally = z.infer<typeof ResultTallySchema>;

/** One thing's conversations beside everybody's, which says nothing of cause: the two did different work. */
export const ResultsBesideSchema = z.object({
    own: ResultTallySchema.describe("The conversations that used it."),
    all: ResultTallySchema.describe("Every conversation that was judged, these among them. Only those in a skill's test are."),
});
export type ResultsBeside = z.infer<typeof ResultsBesideSchema>;

// Judged conversations a test waits for on each side before it says anything. With results right the first time in about
// four of five (30 conversations read on 2026-12-30), that many tells a difference of some 14 points from chance four times
// in five. Decided before the first one is counted: a test read every day and stopped when it looked good would find a
// difference between two identical halves.
export const TRIAL_SIDE = 150;

export const SkillTrialOutcomeSchema = z
    .enum(["running", "helps", "hurts", "same"])
    .describe(
        "`running` until each side has the conversations it waits for. Then `helps` or `hurts` where the two sides differ by more than chance explains, else `same`: no difference big enough to see.",
    );
export type SkillTrialOutcome = z.infer<typeof SkillTrialOutcomeSchema>;

export const SkillTrialReadingSchema = z.object({
    since: z.string().describe("When the test began, as an ISO time."),
    outcome: SkillTrialOutcomeSchema,
    with: ResultTallySchema.describe("The conversations that reached for the skill and got it."),
    without: ResultTallySchema.describe("The conversations that reached for it and were told it was held out."),
    side: z.number().int().positive().describe("How many judged conversations each side waits for."),
    difference: z
        .object({ points: z.number(), low: z.number(), high: z.number() })
        .optional()
        .describe("How much more often it was right the first time with the skill, in percentage points, and the 95% interval around it. Absent while the test runs."),
});
export type SkillTrialReading = z.infer<typeof SkillTrialReadingSchema>;

/** A skill under test, as the settings hold it: a new `since` is a new test, which counts nothing of the last one. */
export const SkillTrialSchema = z.object({
    skill: z.string().min(1).describe("The skill's name."),
    since: z.string().describe("When the test was started, as an ISO time."),
});
export type SkillTrial = z.infer<typeof SkillTrialSchema>;
export const SKILL_TRIALS_MAX = 10;
