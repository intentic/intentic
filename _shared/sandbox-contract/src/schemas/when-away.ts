// WHEN THE OWNER IS AWAY (settings `whenAway`): an agent that would stop to ask them something carries on instead. A turn
// left running used to park on its first question until they were back, and they came back to a question rather than to
// work. Away is nobody having been at the editor for a while (`afterMinutes`, counted by the daemon from the last moment
// somebody was: its system/presence.ts), at any hour, and ends the moment somebody is back.
//
// (2026-12-22) It was a night until then: hours the owner sleeps, on the sandbox's clock, with half an hour away added
// beside them on 2026-12-19. The half hour answered every question the hours did but one asked in its first thirty
// minutes, so the hours, their clock and their morning went, and the wait became the owner's to choose. The name of the
// guardrail that answers such a question (`agents.nightQuestions`) and of a card's mark (`night`) are stored and spoken
// by copies already out there, and stay. What clients from before still read and write is night-hours.ts.
//
// The wait can be skipped by hand (`leftAt`, the Agents board's moon): the owner who says they are leaving is away from
// the moment nobody is at the editor, until somebody is back at it, which the daemon notices and takes the stamp out.

import { z } from "zod";
import type { GuardrailRule } from "./guardrails.js";

// What a question an agent asks while the owner is away gets. `decide`: the sandbox answers it with the option the agent
// recommends, and the agent lists what was decided for the owner in its last message. `defer`: the sandbox tells the
// agent the question waits for them, and the agent finishes everything that does not hang on it, then ends with the
// question. The owner's guardrails say which (`agents.nightQuestions`: allow decides, queue defers, Comfort allows and
// Secure queues); the settings only show it (ServedWhenAwaySchema).
export const NightQuestionsSchema = z.enum(["decide", "defer"]);
export type NightQuestions = z.infer<typeof NightQuestionsSchema>;

/** How long nobody has to have been at the editor before the owner counts as away, until they choose otherwise. */
export const AWAY_MINUTES_DEFAULT = 30;
// Below five minutes a coffee is an absence; past a day the switch is what the owner means.
export const AWAY_MINUTES_MIN = 5;
export const AWAY_MINUTES_MAX = 24 * 60;

export const WhenAwaySchema = z.object({
    carryOn: z
        .boolean()
        .default(true)
        .describe(
            "Whether agents carry on by themselves once nobody has been at the editor for `afterMinutes`. Off, every question waits for an answer however long that takes, except after you said you were leaving (`leftAt`).",
        ),
    afterMinutes: z
        .number()
        .int()
        .min(AWAY_MINUTES_MIN)
        .max(AWAY_MINUTES_MAX)
        .default(AWAY_MINUTES_DEFAULT)
        .describe("How many minutes nobody has to have been at the editor before you count as away."),
    leftAt: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe(
            "When you said you were leaving, in milliseconds since the epoch. From then you count as away as soon as nobody is at the editor, without the wait and whether or not `carryOn` is on. The sandbox takes it out once somebody is back at the editor.",
        ),
});
export type WhenAway = z.infer<typeof WhenAwaySchema>;

// (2026-12-24) As the routes serve it, with what a question gets then, which the guardrails say: stored here until then,
// in a file an agent writes. The phone's moon reads it off the settings. `leftAt` stays last, as it was stored: an editor
// from before compares what it saved with what it reads back as text, and would say the save was not kept.
export const ServedWhenAwaySchema = z.object({
    carryOn: WhenAwaySchema.shape.carryOn,
    afterMinutes: WhenAwaySchema.shape.afterMinutes,
    questions: NightQuestionsSchema.default("decide").describe(
        "What a question an agent asks while you are away gets, as your guardrails' `agents.nightQuestions` answers it: `decide` goes with the agent's recommendation, `defer` keeps it until you are back. Read only: change it there, and a value sent here is ignored.",
    ),
    leftAt: WhenAwaySchema.shape.leftAt,
});
export type ServedWhenAway = z.infer<typeof ServedWhenAwaySchema>;

const WHEN_AWAY =
    "What agents do while you are away: once nobody has been at the editor for as long as you say, or as soon as nobody is after you said you were leaving, a question an agent asks no longer stops its turn until you are back. It is answered with the agent's own recommendation, or kept for you while the agent finishes everything else, as your guardrails' `agents.nightQuestions` says. A plan an agent chose to make is approved the same way where they go with the recommendation; permissions, held commands and anything asked of a named person still wait for you.";

// The settings' `whenAway` field, described here so settings.ts holds one line for it. On after half an hour until the
// owner moves or switches it off; it took the place of `nightHours` on 2026-12-22 (settings-history.ts).
export const whenAwaySetting = WhenAwaySchema.prefault({}).describe(WHEN_AWAY);
export const servedWhenAwaySetting = ServedWhenAwaySchema.prefault({}).describe(WHEN_AWAY);

/** The setting with the owner leaving at `at`: the whole object, since a setting is written whole. */
export const leaving = <Away extends WhenAway>(away: Away, at: number): Away => ({ ...away, leftAt: at });

/** The setting with the owner back, and nothing else changed. */
export const returned = <Away extends WhenAway>(away: Away): Omit<Away, "leftAt"> => {
    const { leftAt: _over, ...rest } = away;
    return rest;
};

/** What a question asked while the owner is away gets, by the guardrails' `agents.nightQuestions`: allow decides, anything stricter keeps it. */
export const nightQuestionsBy = (rule: GuardrailRule): NightQuestions => (rule === "allow" ? "decide" : "defer");

/** A time of day on a wall clock, as `HH:MM` from 00:00 to 23:59. */
export const ClockTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time of day as HH:MM, 00:00 to 23:59.");
export type ClockTime = z.infer<typeof ClockTimeSchema>;

// What a mark written since the hours went carries as `until`, which a runner, a phone or an editor from before still
// refuses a card without; `away` beside it is what says it means nothing.
export const NO_END: ClockTime = "00:00";

// What a card carries once the sandbox answered it for an owner who was away, on the reply and on the frozen card: which
// of the answers it got, and why they counted as away, so the agent and the reader who comes back can both tell it apart
// from a pick somebody made. `picked`: a question answered with the agent's own recommendation; `saved`: a question kept
// for the owner; `approved`: a plan the agent chose to make, approved so the work could go on.
export const NightAnswerSchema = z.object({
    outcome: z
        .enum(["picked", "saved", "approved"])
        .describe("How it was answered for you: picked the agent's recommendation, saved the question until you were back, or approved the plan."),
    until: ClockTimeSchema.describe(
        "When the night hours it fell in ended, as HH:MM on the sandbox's clock, on a card from before 2026-12-22. Says nothing where `away` is present.",
    ),
    away: z
        .literal(true)
        .optional()
        .describe(
            "Present when it was answered because nobody was at the editor, rather than inside the night hours sandboxes kept until 2026-12-22.",
        ),
    minutes: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "How many minutes nobody had to have been at the editor. Absent where you had said you were leaving (`left`), and on a card from before 2026-12-22, when it was always 30.",
        ),
    left: z.literal(true).optional().describe("Present when you had said you were leaving, so there was no wait."),
});
export type NightAnswer = z.infer<typeof NightAnswerSchema>;
