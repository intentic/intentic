// NIGHT HOURS AS CLIENTS FROM BEFORE 2026-12-22 KNOW THEM: the setting `whenAway` (when-away.ts) replaced. A phone app and
// an editor tab already open read `nightHours` off the settings for the board's moon and write it back with a night begun
// or ended, or the switch moved, so the settings are served with it beside `whenAway` and a save that moved it is taken as
// the same change to `whenAway` (the daemon's settings.routes.ts). Nothing stores it any more. A phone updates on its own
// schedule and has no floor, so this goes only once no supported copy reads it.
import { z } from "zod";
import { ClockTimeSchema, NightQuestionsSchema, returned, type WhenAway } from "./when-away.js";

export const NightHoursSchema = z.object({
    daily: z.boolean().default(true).describe("`whenAway.carryOn`."),
    from: ClockTimeSchema.default("23:00").describe("Says nothing: always the same time as `to`, which older clients read as no night hours."),
    to: ClockTimeSchema.default("07:00").describe(
        "When an older client says a night begun by hand ends. It ends once somebody is back at the editor.",
    ),
    questions: NightQuestionsSchema.default("decide").describe("`whenAway.questions`."),
    asleepSince: z.number().int().nonnegative().optional().describe("`whenAway.leftAt`."),
});
export type NightHours = z.infer<typeof NightHoursSchema>;

// The served settings' `nightHours` field, described here so settings.ts holds one line for it.
export const servedNightHoursSetting = NightHoursSchema.optional().describe(
    "`whenAway` as clients from before 2026-12-22 read it. Read and write `whenAway` instead.",
);

// The morning an older client draws a night begun by hand until. Both times, so it reads the hours themselves as empty.
const MORNING = "07:00";

/** `whenAway` as an older client reads it. */
export const nightHoursOf = ({ carryOn, questions, leftAt }: WhenAway): NightHours => ({
    daily: carryOn,
    from: MORNING,
    to: MORNING,
    questions,
    ...(leftAt === undefined ? {} : { asleepSince: leftAt }),
});

/**
 * What an older client's save asks of `whenAway`: only what it moved off the `stands` it was served, since it writes the
 * rest of the object back as it read it. Undefined where it moved nothing.
 */
export const whenAwayAsked = (stands: WhenAway, sent: NightHours): WhenAway | undefined => {
    const served = nightHoursOf(stands);
    if (sent.daily === served.daily && sent.questions === served.questions && sent.asleepSince === served.asleepSince) {
        return undefined;
    }
    return {
        ...returned(stands),
        carryOn: sent.daily,
        questions: sent.questions,
        ...(sent.asleepSince === undefined ? {} : { leftAt: sent.asleepSince }),
    };
};
