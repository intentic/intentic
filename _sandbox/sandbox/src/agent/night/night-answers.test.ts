import type { AskQuestion } from "@intentic/sandbox-contract/events/requests";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { NightHoursSchema } from "@intentic/sandbox-contract/schemas/night-hours";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { formatAnswers, parseAnswers } from "../../sessions/vocabulary/question-answers.js";
import { nightReply, OWN_JUDGEMENT, recommendedPicks } from "./night-answers.js";
import { nightClock, type NightNow, nightNow } from "./night-hours.js";

// What night hours answer, and when they are in force at all: the owner's own switch and window on the sandbox's clock,
// and nobody at the editor.

const settingsWith = (nightHours: Partial<ReturnType<typeof NightHoursSchema.parse>>, timezone = "UTC") =>
    SandboxSettingsSchema.parse({ timezone, nightHours: NightHoursSchema.parse(nightHours) });
const THREE_AM = Date.parse("2026-11-05T03:00:00Z");
const NOON = Date.parse("2026-11-05T12:00:00Z");

const DECIDE: NightNow = { questions: "decide", until: "07:00" };
const DEFER: NightNow = { questions: "defer", until: "07:00" };

const ask = (options: readonly string[], multiSelect = false, question = "Which approach?"): AskQuestion => ({
    question,
    header: "Approach",
    multiSelect,
    options: options.map((label) => ({ label, description: `${label}, described` })),
});

test("in force only when switched on, inside the window, and with nobody at the editor", () => {
    const on = settingsWith({ daily: true });
    expect(nightNow(on, [], THREE_AM)).toEqual({ questions: "decide", until: "07:00" });
    // Somebody up at 3 a.m. and at a screen is asked as on any evening.
    expect(nightNow(on, ["owner@corp.com"], THREE_AM)).toBeUndefined();
    expect(nightNow(on, [], NOON)).toBeUndefined();
    expect(nightNow(settingsWith({ daily: false }), [], THREE_AM)).toBeUndefined();
    expect(nightNow(undefined, [], THREE_AM)).toBeUndefined();
});

test("a night begun by hand is night until the next morning, hours switched on or not, and the editor rule still holds", () => {
    const earlyNight = Date.parse("2026-11-04T21:10:00Z");
    const byHand = settingsWith({ daily: false, questions: "defer", asleepSince: earlyNight });
    expect(nightNow(byHand, [], Date.parse("2026-11-04T21:30:00Z"))).toEqual({ questions: "defer", until: "07:00" });
    expect(nightNow(byHand, [], THREE_AM)).toEqual({ questions: "defer", until: "07:00" });
    // Said good night and lingered at the chat: still asked.
    expect(nightNow(byHand, ["owner@corp.com"], Date.parse("2026-11-04T21:30:00Z"))).toBeUndefined();
    // The morning ends it by itself, and the evening after is an ordinary one again.
    expect(nightNow(byHand, [], Date.parse("2026-11-05T07:00:00Z"))).toBeUndefined();
    expect(nightNow(byHand, [], Date.parse("2026-11-05T21:30:00Z"))).toBeUndefined();
});

test("read on the sandbox's clock: 03:00 UTC is 04:00 in Warsaw, still night; 06:30 UTC is morning there", () => {
    const warsaw = settingsWith({ daily: true, questions: "defer" }, "Europe/Warsaw");
    expect(nightNow(warsaw, [], THREE_AM)).toEqual({ questions: "defer", until: "07:00" });
    expect(nightNow(warsaw, [], Date.parse("2026-11-05T06:30:00Z"))).toBeUndefined();
});

// Lets every read the clock started settle.
const reads = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("the clock answers from its last read, and a saved change is the one the next card gets", async () => {
    let stored = settingsWith({ daily: false });
    const listeners: (() => void)[] = [];
    const clock = nightClock({
        read: () => Promise.resolve(stored),
        onSet: (listener) => {
            listeners.push(listener);
            return () => undefined;
        },
        atEditor: () => [],
        clock: () => THREE_AM,
    });
    // Nothing read yet: nothing is answered for anyone on a guess.
    expect(clock.now()).toBeUndefined();
    // A save heard while the first read is still on its way is read again after it, never lost behind it.
    stored = settingsWith({ daily: true });
    for (const listener of listeners) {
        listener();
    }
    await reads();
    expect(clock.now()).toEqual(DECIDE);
    stored = settingsWith({ daily: false });
    for (const listener of listeners) {
        listener();
    }
    await reads();
    expect(clock.now()).toBeUndefined();
});

test("the clock tells its listeners after a saved change is read, when somebody leaves the editor, and as the night begins", async () => {
    jest.useFakeTimers();
    try {
        // 22:00 on the sandbox's clock (UTC), an hour before the window opens.
        let at = Date.parse("2026-11-04T22:00:00Z");
        jest.setSystemTime(at);
        let stored = settingsWith({ daily: false });
        const sets: (() => void)[] = [];
        const presence: (() => void)[] = [];
        let atEditor: string[] = ["Ann"];
        const clock = nightClock({
            read: () => Promise.resolve(stored),
            onSet: (listener) => {
                sets.push(listener);
                return () => undefined;
            },
            onPresence: (listener) => {
                presence.push(listener);
                return () => presence.splice(presence.indexOf(listener), 1);
            },
            atEditor: () => atEditor,
            clock: () => at,
        });
        let told = 0;
        const stop = clock.onChange(() => {
            told += 1;
        });
        clock.now();
        await advanceTimersByTimeAsync(1);
        // Off: nothing on the clock is armed, however long the evening.
        expect(jest.getTimerCount()).toBe(0);
        const afterRead = told;
        stored = settingsWith({ daily: true });
        for (const listener of sets) {
            listener();
        }
        await advanceTimersByTimeAsync(1);
        expect(told).toBe(afterRead + 1);
        // On: one timer, for 23:00.
        expect(jest.getTimerCount()).toBe(1);
        atEditor = [];
        for (const listener of presence) {
            listener();
        }
        expect(told).toBe(afterRead + 2);
        at = Date.parse("2026-11-04T23:00:00Z");
        await advanceTimersByTimeAsync(60 * 60_000);
        expect(told).toBe(afterRead + 3);
        expect(clock.now()).toEqual(DECIDE);
        stop();
        expect(presence).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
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
    expect(nightReply("r-1", { questions: [pick, open] }, DECIDE)).toEqual({
        kind: "question",
        requestId: "r-1",
        answers: { "Which approach?": ["Rewrite it (Recommended)"], "What should it be called?": [OWN_JUDGEMENT] },
        night: { outcome: "picked", until: "07:00" },
    });
});

test("under defer, the question is kept for the morning in words every runtime hands its agent as they are", () => {
    const reply = nightReply("r-2", { questions: [ask(["A", "B"])] }, DEFER);
    expect(reply).toMatchObject({ kind: "question", requestId: "r-2", night: { outcome: "saved", until: "07:00" } });
    const words = reply?.kind === "question" ? reply.answers?.["Which approach?"]?.[0] : undefined;
    expect(words).toContain("kept for the morning");
    expect(words).toContain("Do not decide it yourself");
});

test("a plan the agent chose is approved under decide, and waits for the morning under defer", () => {
    expect(nightReply("p-1", { plan: true }, DECIDE)).toMatchObject({ kind: "plan", requestId: "p-1", approve: true, night: { outcome: "approved", until: "07:00" } });
    expect(nightReply("p-1", { plan: true }, DEFER)).toBeUndefined();
});

test("the agent reads who chose, so it never takes a night pick for the owner's own", () => {
    const question = ask(["Keep it", "Rewrite it (Recommended)"]);
    const picked = nightReply("r-3", { questions: [question] }, DECIDE);
    const saved = nightReply("r-4", { questions: [question] }, DEFER);
    if (picked?.kind !== "question" || saved?.kind !== "question") {
        throw new Error("a question card is answered with a question reply");
    }
    const pickedText = formatAnswers([question], picked);
    expect(pickedText).toContain("it is the owner's night");
    expect(pickedText).toContain("- Approach: Rewrite it (Recommended)");
    expect(pickedText).toContain("Decided while you slept");
    expect(formatAnswers([question], saved)).toContain("end your turn with this question and your recommendation");
});

// Nobody at the editor for half an hour is night too, with the switch on, at any hour and with no morning to end it.
describe("nobody at the editor for half an hour", () => {
    const HALF_HOUR = 30 * 60_000;
    const AWAY: NightNow = { questions: "decide", until: "07:00", away: true };

    test("is night under the same switch, by day as by night, and ends with anybody at the editor", () => {
        const on = settingsWith({ daily: true });
        expect(nightNow(on, [], NOON, HALF_HOUR)).toEqual({ questions: "decide", until: "07:00", away: true });
        expect(nightNow(on, [], NOON, HALF_HOUR - 1)).toBeUndefined();
        expect(nightNow(on, ["owner@corp.com"], NOON, 5 * HALF_HOUR)).toBeUndefined();
        expect(nightNow(settingsWith({ daily: false }), [], NOON, 5 * HALF_HOUR)).toBeUndefined();
        // Inside the window the hours' own morning is what the night ends at.
        expect(nightNow(on, [], THREE_AM, 5 * HALF_HOUR)).toEqual({ questions: "decide", until: "07:00" });
        expect(nightNow(settingsWith({ daily: true, questions: "defer" }), [], NOON, HALF_HOUR)).toEqual({ questions: "defer", until: "07:00", away: true });
    });

    test("is told to the agent in words that say what it is, and wait for the owner's return", () => {
        const question = ask(["Keep it", "Rewrite it (Recommended)"]);
        const picked = nightReply("r-5", { questions: [question] }, AWAY);
        const saved = nightReply("r-6", { questions: [question] }, { ...AWAY, questions: "defer" });
        const plan = nightReply("p-2", { plan: true }, AWAY);
        // The mark says `away`, which no reader of the hours' own end mistakes for the hours.
        expect(picked).toMatchObject({ night: { outcome: "picked", away: true } });
        expect(plan).toMatchObject({ kind: "plan", approve: true, night: { outcome: "approved" } });
        expect(plan?.kind === "plan" ? plan.feedback : "").toContain("nobody has been at the editor for 30 minutes");
        if (picked?.kind !== "question" || saved?.kind !== "question") {
            throw new Error("a question card is answered with a question reply");
        }
        const pickedText = formatAnswers([question], picked);
        expect(pickedText).toContain("nobody has been at the editor for 30 minutes");
        expect(pickedText).not.toContain("night hours run until");
        // A session rebuilt from the stored words reads the same reply back.
        // The stored words carry no hour, so `until` reads as none: the mark's `away` is what says so.
        const rebuilt = (reply: typeof picked): typeof picked => ({ ...reply, night: { ...reply.night!, until: "00:00" } });
        expect(parseAnswers([question], "r-5", pickedText)).toEqual(rebuilt(picked));
        expect(parseAnswers([question], "r-6", formatAnswers([question], saved))).toEqual(rebuilt(saved));
    });

    test("is heard by the clock when the half hour is reached, with nobody back", async () => {
        jest.useFakeTimers();
        try {
            let at = Date.parse("2026-11-05T12:00:00Z");
            jest.setSystemTime(at);
            const left = at;
            const clock = nightClock({
                read: () => Promise.resolve(settingsWith({ daily: true })),
                onSet: () => () => undefined,
                atEditor: () => [],
                quietMs: () => at - left,
                clock: () => at,
            });
            let told = 0;
            const stop = clock.onChange(() => {
                told += 1;
            });
            clock.now();
            await advanceTimersByTimeAsync(1);
            const afterRead = told;
            expect(clock.now()).toBeUndefined();
            // One timer, for the half hour: the window opens at 23:00, later.
            expect(jest.getTimerCount()).toBe(1);
            at += HALF_HOUR;
            await advanceTimersByTimeAsync(HALF_HOUR);
            expect(told).toBe(afterRead + 1);
            expect(clock.now()).toEqual(AWAY);
            stop();
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });
});
