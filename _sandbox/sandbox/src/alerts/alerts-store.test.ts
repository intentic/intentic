import type { Alert, AlertRaise } from "@intentic/sandbox-contract/schemas/alerts";
import { ALERT_CARRIED_OUT_MS, ALERT_HOLD_MS, ALERT_KEPT_MS, ALERT_MISSED_MS, ALERTS_MISSED_MOST, ALERTS_OPEN_MOST, AlertRefused, createAlertStore } from "./alerts-store.js";

const RAISE: AlertRaise = {
    title: "theo posted on X",
    action: "Reply",
    minutes: 15,
    limit: 280,
    otherwise: "Nothing is sent",
    choices: [
        { id: "a", text: "first" },
        { id: "b", text: "second" },
    ],
};
const MINUTE = 60_000;

// A store on a clock of the test's own: `pass` moves it and runs what came due, as the one timer would.
const standing = () => {
    let at = 1_000_000;
    let due: { at: number; run: () => void } | undefined;
    const heard: string[] = [];
    const say = (what: string) => (alert: Alert) => void heard.push(`${what}:${alert.state}`);
    const store = createAlertStore({
        now: () => at,
        changed: () => undefined,
        raised: say("raised"),
        nudged: say("nudged"),
        ended: say("ended"),
        wake: (afterMs, run) => {
            const armed = { at: at + afterMs, run };
            due = armed;
            return () => {
                due = due === armed ? undefined : due;
            };
        },
    });
    const pass = (ms: number): void => {
        const until = at + ms;
        while (due !== undefined && due.at <= until) {
            const { at: when, run } = due;
            due = undefined;
            at = Math.max(at, when);
            run();
        }
        at = until;
    };
    return { store, heard, pass, armed: () => due !== undefined };
};

const never = new AbortController().signal;
const reasonOf = (work: () => unknown): string | undefined => {
    try {
        work();
        return undefined;
    } catch (error) {
        return error instanceof AlertRefused ? error.reason : "another failure";
    }
};

test("an answer reaches whoever waits, with the words as the person left them, and their outcome is on the card", async () => {
    const { store, heard } = standing();
    const { id } = store.raise(RAISE, "canoe");
    const waited = store.wait(id, 90_000, never);
    store.answer(id, { kind: "send", choice: "b", text: "second, edited" }, "me@example.com");
    expect((await waited).answer).toMatchObject({ choice: "b", text: "second, edited", by: "me@example.com" });
    store.done(id, { ok: true, words: "Reply posted", url: "https://x.com/me/status/1" });
    expect(store.list().alerts[0]).toMatchObject({ state: "answered", outcome: { ok: true, words: "Reply posted" } });
    expect(heard).toEqual(["raised:open", "ended:answered"]);
});

const DIRECT: AlertRaise = { ...RAISE, delivery: { kind: "x-reply", account: "x" } };

test("hold, skip, withdrawal, timeout and a rejected answer never invoke a direct sender", () => {
    const { store, pass } = standing();
    const calls: string[] = [];
    const raise = () =>
        store.raise(DIRECT, "watch", async (text) => {
            calls.push(text);
            return { ok: true, words: "Posted" };
        }).id;
    const skip = raise();
    store.answer(skip, { kind: "hold" }, undefined);
    expect(reasonOf(() => store.answer(skip, { kind: "send", text: "x".repeat(281) }, undefined))).toBe("long");
    store.answer(skip, { kind: "skip" }, undefined);
    store.done(raise(), { ok: false, words: "Gone" });
    const lapsed = raise();
    pass(15 * MINUTE);
    expect(reasonOf(() => store.answer(lapsed, { kind: "send", text: "first" }, undefined))).toBe("over");
    expect(calls).toEqual([]);
});

test("a lost browser response releases a waiting job with a failure without retrying", async () => {
    const { store } = standing();
    let attempts = 0;
    const { id } = store.raise(DIRECT, "watch", async () => {
        attempts++;
        throw new Error("browser closed");
    });
    const waiting = store.wait(id, MINUTE, never);
    store.answer(id, { kind: "send", text: "once" }, undefined);
    expect((await waiting).outcome).toMatchObject({ ok: false });
    expect(reasonOf(() => store.answer(id, { kind: "send", text: "twice" }, undefined))).toBe("over");
    expect(attempts).toBe(1);
});

test("nobody answering lapses it at its time, after the devices were told once more, and a late answer is refused", async () => {
    const { store, heard, pass } = standing();
    const { id } = store.raise(RAISE, undefined);
    const waited = store.wait(id, 60 * MINUTE, never);
    pass(5 * MINUTE);
    expect(heard).toEqual(["raised:open", "nudged:open"]);
    pass(10 * MINUTE);
    expect((await waited).state).toBe("lapsed");
    expect(reasonOf(() => store.answer(id, { kind: "send", text: "too late" }, undefined))).toBe("over");
    expect(heard).toEqual(["raised:open", "nudged:open", "ended:lapsed"]);
});

// Its raiser may act the moment it lapses, so words half typed must not be overtaken; one hold, or it never lapses.
test("somebody still writing at the end gets a little longer, once", () => {
    const { store, pass } = standing();
    const { id, expiresAt } = store.raise(RAISE, undefined);
    pass(15 * MINUTE - 10_000);
    store.answer(id, { kind: "hold" }, undefined);
    const held = store.get(id);
    expect(held).toMatchObject({ state: "open", expiresAt: expiresAt - 10_000 + ALERT_HOLD_MS });
    pass(ALERT_HOLD_MS - 1000);
    store.answer(id, { kind: "hold" }, undefined);
    expect(store.get(id)?.expiresAt).toBe(held?.expiresAt);
    pass(1000);
    expect(store.get(id)?.state).toBe("lapsed");
});

test("only one answer wins, and a skip sends nothing", () => {
    const { store } = standing();
    const { id } = store.raise(RAISE, undefined);
    expect(store.answer(id, { kind: "skip" }, undefined)).toMatchObject({ state: "skipped" });
    expect(store.get(id)?.answer).toBeUndefined();
    expect(reasonOf(() => store.answer(id, { kind: "send", text: "first" }, undefined))).toBe("over");
});

test("words past the destination's limit are refused and the alert keeps standing", () => {
    const { store } = standing();
    const { id } = store.raise(RAISE, undefined);
    expect(reasonOf(() => store.answer(id, { kind: "send", text: "x".repeat(281) }, undefined))).toBe("long");
    expect(store.get(id)?.state).toBe("open");
});

test("as many as a person is interrupted with at once, then no more until one is over", () => {
    const { store } = standing();
    const raised = Array.from({ length: ALERTS_OPEN_MOST }, () => store.raise(RAISE, undefined));
    expect(reasonOf(() => store.raise(RAISE, undefined))).toBe("full");
    store.answer(raised[0]?.id ?? "", { kind: "skip" }, undefined);
    expect(reasonOf(() => store.raise(RAISE, undefined))).toBeUndefined();
});

test("its raiser closing one still open withdraws it", () => {
    const { store, heard } = standing();
    const { id } = store.raise(RAISE, undefined);
    expect(store.done(id, { ok: false, words: "The post was deleted" })).toMatchObject({ state: "withdrawn", outcome: { words: "The post was deleted" } });
    expect(heard).toEqual(["raised:open", "ended:withdrawn"]);
});

test("an answer nobody carried out stops saying it is on its way, then is forgotten, and no timer is left behind", () => {
    const { store, pass, armed } = standing();
    const { id } = store.raise(RAISE, undefined);
    store.answer(id, { kind: "send", text: "first" }, undefined);
    pass(ALERT_CARRIED_OUT_MS);
    expect(store.get(id)?.outcome).toMatchObject({ ok: false });
    pass(ALERT_KEPT_MS);
    expect(store.get(id)).toBeUndefined();
    expect(armed()).toBe(false);
});

// Its push is gone with it, so without this whoever was away finds nothing that says what rang.
test("one that ran out stands for each person until they were shown it, and for a day at most", () => {
    const { store, pass } = standing();
    const { id } = store.raise(RAISE, undefined);
    const missedBy = (by: string): readonly (boolean | undefined)[] => store.list(by).alerts.map((alert) => alert.missed);
    store.answer(id, { kind: "seen" }, "ada");
    expect(missedBy("ada")).toEqual([undefined]);
    pass(15 * MINUTE);
    expect(missedBy("ada")).toEqual([true]);
    store.answer(id, { kind: "seen" }, "ada");
    // Just over, so what came of it can still be said to the one who saw it end.
    expect([missedBy("ada"), missedBy("grace")]).toEqual([[undefined], [true]]);
    pass(ALERT_KEPT_MS);
    expect([missedBy("ada"), missedBy("grace")]).toEqual([[], [true]]);
    pass(ALERT_MISSED_MS);
    expect(missedBy("grace")).toEqual([]);
});

test("a night of alerts nobody was there for leaves the newest of them", () => {
    const { store, pass } = standing();
    const raised = Array.from({ length: ALERTS_MISSED_MOST + 2 }, () => {
        const { id } = store.raise(RAISE, undefined);
        pass(30 * MINUTE);
        return id;
    });
    expect(store.list("ada").alerts.map(({ id }) => id)).toEqual(raised.slice(2).toReversed());
});

test("a wait answers with the alert still open once its hold is up", async () => {
    const { store } = standing();
    const { id } = store.raise(RAISE, undefined);
    expect((await store.wait(id, 1, never)).state).toBe("open");
    await expect(store.wait("alert_gone", 1, never)).rejects.toThrow(AlertRefused);
});
