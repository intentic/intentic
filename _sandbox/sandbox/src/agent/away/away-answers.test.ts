import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { WhenAway } from "@intentic/sandbox-contract/schemas/when-away";
import { formatAnswers, parseAnswers } from "../../sessions/vocabulary/question-answers.js";
import { awayReply, OWN_JUDGEMENT, recommendedPicks } from "./away-answers.js";
import { awayClock, type AwayNow, awayNow, withAwayQuestions } from "./away.js";

// What the sandbox answers for an owner who is away, and when they are: nobody at the editor, for as long as they chose
// or since they said they were leaving.

const settingsWith = (whenAway: Partial<WhenAway>) => withAwayQuestions(SandboxSettingsSchema.parse({ whenAway }), "allow");
const MINUTE = 60_000;
const NOON = Date.parse("2026-11-05T12:00:00Z");

const DECIDE: AwayNow = { questions: "decide", minutes: 30 };
const DEFER: AwayNow = { questions: "defer", minutes: 30 };
const LEFT: AwayNow = { questions: "decide" };

const ask = (options: readonly string[], multiSelect = false, question = "Which approach?"): AskQuestion => ({
    question,
    header: "Approach",
    multiSelect,
    options: options.map((label) => ({ label, description: `${label}, described` })),
});

test("away once nobody has been at the editor for as long as the owner chose, at any hour, and never with somebody there", () => {
    const usual = settingsWith({});
    expect(awayNow(usual, [], 30 * MINUTE)).toEqual(DECIDE);
    expect(awayNow(usual, [], 30 * MINUTE - 1)).toBeUndefined();
    expect(awayNow(usual, ["owner@corp.com"], 300 * MINUTE)).toBeUndefined();
    expect(awayNow(settingsWith({ afterMinutes: 120 }), [], 119 * MINUTE)).toBeUndefined();
    expect(awayNow(settingsWith({ afterMinutes: 120 }), [], 120 * MINUTE)).toEqual({ questions: "decide", minutes: 120 });
    expect(awayNow(settingsWith({ carryOn: false }), [], 300 * MINUTE)).toBeUndefined();
    expect(awayNow(undefined, [], 300 * MINUTE)).toBeUndefined();
    // What a question gets then is the guardrails' answer: a queue keeps it for the owner.
    expect(awayNow(withAwayQuestions(usual, "queue"), [], 30 * MINUTE)).toEqual(DEFER);
});

test("away with no wait once the owner said they were leaving, switched on or not, and still never with somebody there", () => {
    const leaving = settingsWith({ carryOn: false, leftAt: NOON });
    expect(awayNow(leaving, [], 0)).toEqual(LEFT);
    // Said they were leaving and lingered at the chat: still asked.
    expect(awayNow(leaving, ["owner@corp.com"], 0)).toBeUndefined();
});

// A clock over an editor and settings the test turns, on fake timers.
const clockWith = (over: { readonly stored?: Partial<WhenAway>; readonly atEditor?: string[] } = {}) => {
    const sets: (() => void)[] = [];
    const presence: (() => void)[] = [];
    const world = { stored: settingsWith(over.stored ?? {}), atEditor: over.atEditor ?? [], left: Date.now() };
    const clock = awayClock({
        read: () => Promise.resolve(world.stored),
        onSet: (listener) => {
            sets.push(listener);
            return () => undefined;
        },
        onPresence: (listener) => {
            presence.push(listener);
            return () => presence.splice(presence.indexOf(listener), 1);
        },
        atEditor: () => world.atEditor,
        quietMs: () => (world.atEditor.length > 0 ? 0 : Date.now() - world.left),
    });
    return {
        clock,
        world,
        presence,
        save: (whenAway: Partial<WhenAway>) => {
            world.stored = settingsWith(whenAway);
            sets.forEach((listener) => listener());
        },
    };
};

describe("the clock", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(NOON);
    });
    afterEach(() => jest.useRealTimers());

    test("answers from its last read, and a change saved while a read is on its way is read again after it", async () => {
        const { clock, save } = clockWith({ stored: { carryOn: false } });
        // Nothing read yet: nothing is answered for anyone on a guess.
        expect(clock.now()).toBeUndefined();
        save({ leftAt: NOON });
        await advanceTimersByTimeAsync(1);
        expect(clock.now()).toEqual(LEFT);
    });

    test("tells its listeners after a saved change is read, when somebody leaves the editor, and as the wait runs out", async () => {
        const { clock, world, presence, save } = clockWith({ stored: { carryOn: false }, atEditor: ["Ann"] });
        let told = 0;
        const stop = clock.onChange(() => {
            told += 1;
        });
        clock.now();
        await advanceTimersByTimeAsync(1);
        told = 0;
        save({ afterMinutes: 45 });
        await advanceTimersByTimeAsync(1);
        expect(told).toBe(1);
        // Somebody is at the editor: nothing is counted.
        expect(jest.getTimerCount()).toBe(0);
        world.atEditor = [];
        world.left = Date.now();
        presence.forEach((listener) => listener());
        expect(told).toBe(2);
        expect(clock.now()).toBeUndefined();
        // One timer, for the moment the wait runs out.
        expect(jest.getTimerCount()).toBe(1);
        await advanceTimersByTimeAsync(45 * MINUTE);
        expect(told).toBe(3);
        expect(clock.now()).toEqual({ questions: "decide", minutes: 45 });
        stop();
        expect(presence).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(0);
    });
});

test("the pick is the option the agent marked recommended, else the first, where the ask tool says to put it", () => {
    expect(recommendedPicks(ask(["Keep it", "Rewrite it (Recommended)"]))).toEqual(["Rewrite it (Recommended)"]);
    expect(recommendedPicks(ask(["Keep it", "Rewrite it"]))).toEqual(["Keep it"]);
    // Several marked on a multi-select card are all taken; on a single-select only the first.
    expect(recommendedPicks(ask(["A (recommended)", "B (Recommended)", "C"], true))).toEqual(["A (recommended)", "B (Recommended)"]);
    expect(recommendedPicks(ask(["A (Recommended)", "B (Recommended)"]))).toEqual(["A (Recommended)"]);
    expect(recommendedPicks({ ...ask([]), options: [] })).toEqual([]);
});

test("under decide, every question on the card gets its pick, and a free-form one the agent's own judgement", () => {
    const pick = ask(["Keep it", "Rewrite it (Recommended)"]);
    const open = { ...ask([], false, "What should it be called?"), options: [] };
    expect(awayReply("r-1", { questions: [pick, open] }, DECIDE)).toEqual({
        kind: "question",
        requestId: "r-1",
        answers: { "Which approach?": ["Rewrite it (Recommended)"], "What should it be called?": [OWN_JUDGEMENT] },
        night: { outcome: "picked", until: "00:00", away: true, minutes: 30 },
    });
});

test("a plan the agent chose is approved under decide, and waits for the owner under defer", () => {
    expect(awayReply("p-1", { plan: true }, DECIDE)).toMatchObject({ kind: "plan", requestId: "p-1", approve: true, night: { outcome: "approved", away: true, minutes: 30 } });
    expect(awayReply("p-1", { plan: true }, DEFER)).toBeUndefined();
});

describe("the agent reads who chose and why, so it never takes the pick for the owner's own", () => {
    const question = ask(["Keep it", "Rewrite it (Recommended)"]);

    test.each([
        [DECIDE, "nobody has been at the editor for 30 minutes"],
        [{ ...DECIDE, minutes: 90 }, "nobody has been at the editor for 90 minutes"],
        [LEFT, "they said they were leaving, and nobody is at the editor"],
    ])("%j", (away, because) => {
        const picked = awayReply("r-3", { questions: [question] }, away);
        const saved = awayReply("r-4", { questions: [question] }, { ...away, questions: "defer" });
        const plan = awayReply("p-2", { plan: true }, away);
        if (picked?.kind !== "question" || saved?.kind !== "question") {
            throw new Error("a question card is answered with a question reply");
        }
        expect(plan?.kind === "plan" ? plan.feedback : "").toContain(because);
        const pickedText = formatAnswers([question], picked);
        expect(pickedText).toContain(because);
        expect(pickedText).toContain("- Approach: Rewrite it (Recommended)");
        const savedText = formatAnswers([question], saved);
        expect(savedText).toContain(because);
        expect(savedText).toContain("Do not decide it yourself");
        // A session rebuilt from the stored words reads the same reply back.
        expect(parseAnswers([question], "r-3", pickedText)).toEqual(picked);
        expect(parseAnswers([question], "r-4", savedText)).toEqual(saved);
    });

    // (2026-12-22) What sessions stored while there were night hours still say.
    test("words stored before the hours went still read back as what they were", () => {
        const tail = 'Carry on with it, keep the choice easy to undo, and list it in your final message under "Decided while you slept", so they can overturn it when they are back.';
        const picked = (head: string): string => `${head}, so the sandbox answered for them with the option you recommended:\n- Approach: Keep it\n\n${tail}`;
        const HOURS = "Nobody answered: it is the owner's night (night hours run until 07:00 on the sandbox's clock, and nobody is at the editor)";
        const HALF_HOUR = "Nobody answered: it is the owner's night (nobody has been at the editor for 30 minutes and their night hours are on)";
        const answers = { "Which approach?": ["Keep it"] };
        expect(parseAnswers([question], "r-5", picked(HOURS))).toEqual({ kind: "question", requestId: "r-5", answers, night: { outcome: "picked", until: "07:00" } });
        expect(parseAnswers([question], "r-6", picked(HALF_HOUR))).toEqual({ kind: "question", requestId: "r-6", answers, night: { outcome: "picked", until: "00:00", away: true, minutes: 30 } });
        const kept = `${HOURS}, so this question is kept for the morning instead of waiting on them. Do not decide it yourself.`;
        expect(parseAnswers([question], "r-7", kept)).toEqual({ kind: "question", requestId: "r-7", answers: { "Which approach?": [kept] }, night: { outcome: "saved", until: "07:00" } });
    });
});
