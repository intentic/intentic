import { nightHoursOf, NightHoursSchema, whenAwayAsked } from "./night-hours.js";
import { leaving, NightAnswerSchema, nightQuestionsBy, returned, WhenAwaySchema } from "./when-away.js";

const LEFT = 1_766_400_000_000;

test("a new sandbox's agents carry on once nobody has been at the editor for half an hour, until the owner says otherwise", () => {
    expect(WhenAwaySchema.parse({})).toEqual({ carryOn: true, afterMinutes: 30, questions: "decide" });
    // An explicit off is the owner's own and stays.
    expect(WhenAwaySchema.parse({ carryOn: false }).carryOn).toBe(false);
});

test("the wait is whole minutes, from five to a day", () => {
    for (const afterMinutes of [5, 45, 24 * 60]) {
        expect(WhenAwaySchema.parse({ afterMinutes }).afterMinutes).toBe(afterMinutes);
    }
    for (const afterMinutes of [0, 4, 7.5, 24 * 60 + 1]) {
        expect(WhenAwaySchema.safeParse({ afterMinutes }).success).toBe(false);
    }
});

test("leaving and coming back move only the stamp, since a setting is written whole", () => {
    const away = WhenAwaySchema.parse({ carryOn: false, afterMinutes: 60, questions: "defer" });
    expect(leaving(away, LEFT)).toEqual({ ...away, leftAt: LEFT });
    expect(returned(leaving(away, LEFT))).toEqual(away);
    expect("leftAt" in returned(leaving(away, LEFT))).toBe(false);
});

// Who answers such a question is the guardrails' `agents.nightQuestions`; the settings' own `questions` may only keep it.
test("a question is decided only where the guardrails allow it and the settings never said defer", () => {
    expect(nightQuestionsBy("allow", "decide")).toBe("decide");
    expect(nightQuestionsBy("queue", "decide")).toBe("defer");
    expect(nightQuestionsBy("allow", "defer")).toBe("defer");
    expect(nightQuestionsBy("queue", "defer")).toBe("defer");
});

test("a card's mark from before the hours went still reads", () => {
    for (const mark of [{ outcome: "picked", until: "07:00" }, { outcome: "saved", until: "07:00", away: true }] as const) {
        expect(NightAnswerSchema.parse(mark)).toEqual(mark);
    }
});

// A phone app and an open tab from before 2026-12-22 read `nightHours` and write it back whole.
describe("clients that know night hours", () => {
    const stands = WhenAwaySchema.parse({ afterMinutes: 60 });

    test("read an empty window, the switch, and when the owner said they were leaving", () => {
        expect(nightHoursOf(stands)).toEqual({ daily: true, from: "07:00", to: "07:00", questions: "decide" });
        expect(nightHoursOf(leaving(stands, LEFT)).asleepSince).toBe(LEFT);
        expect(NightHoursSchema.parse(nightHoursOf(leaving(stands, LEFT)))).toEqual(nightHoursOf(leaving(stands, LEFT)));
    });

    test("writing it back as they read it asks for nothing", () => {
        expect(whenAwayAsked(stands, nightHoursOf(stands))).toBeUndefined();
        // The times mean nothing, so moving one is no change either.
        expect(whenAwayAsked(stands, { ...nightHoursOf(stands), from: "22:00" })).toBeUndefined();
    });

    test("beginning a night is leaving, ending it is being back, and the switch is the switch", () => {
        expect(whenAwayAsked(stands, { ...nightHoursOf(stands), asleepSince: LEFT })).toEqual(leaving(stands, LEFT));
        expect(whenAwayAsked(leaving(stands, LEFT), nightHoursOf(stands))).toEqual(stands);
        expect(whenAwayAsked(stands, { ...nightHoursOf(stands), daily: false })).toEqual({ ...stands, carryOn: false });
    });
});
