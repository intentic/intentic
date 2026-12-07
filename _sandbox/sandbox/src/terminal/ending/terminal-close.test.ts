import { type CloseMarks, createTerminalCloses } from "./terminal-close.js";

// The bookkeeping of a close with an undo, against tmux marks kept in a map, a clock the test moves, and timers it fires.

const GRACE = 10_000;

const setup = (sessions: readonly string[] = ["web-a", "web-b", "panel-app"]) => {
    let clock = 1_000_000;
    const live = new Set(sessions);
    const marked = new Map<string, number>();
    const ended: string[] = [];
    const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
    let failEnd = false;
    let hold: Promise<void> | undefined;
    const marks: CloseMarks = {
        mark: async (session, closeAt) => {
            if (!live.has(session)) {
                return false;
            }
            marked.set(session, closeAt);
            return true;
        },
        unmark: async (session) => live.has(session) && marked.delete(session),
        markOf: async (session) => marked.get(session),
        marked: async () => new Map(marked),
    };
    const closes = createTerminalCloses({
        end: async (session) => {
            await hold;
            if (failEnd) {
                throw new Error("tmux said no");
            }
            ended.push(session);
            live.delete(session);
            marked.delete(session);
        },
        logger: { warn: () => {}, info: () => {} },
        marks,
        now: () => clock,
        graceMs: GRACE,
        schedule: (run, ms) => {
            const timer = { at: clock + ms, run, cancelled: false };
            timers.push(timer);
            return () => {
                timer.cancelled = true;
            };
        },
    });
    // Moves the clock and fires every timer due by then, letting each ending settle.
    const advance = async (ms: number): Promise<void> => {
        clock += ms;
        for (const timer of timers.splice(0)) {
            if (timer.cancelled) {
                continue;
            }
            if (timer.at <= clock) {
                timer.run();
            } else {
                timers.push(timer);
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return {
        closes,
        marked,
        ended,
        live,
        advance,
        armed: () => timers.filter((timer) => !timer.cancelled).length,
        failEnds: (fail: boolean) => {
            failEnd = fail;
        },
        // Endings wait until the answer is called.
        holdEnds: (): (() => void) => {
            let release = (): void => {};
            hold = new Promise((resolve) => {
                release = resolve;
            });
            return release;
        },
        now: () => clock,
    };
};

test("a close marks the session with its deadline and ends it then, not before", async () => {
    const { closes, marked, ended, advance, now } = setup();
    const closeAt = await closes.close("web-a");

    expect(closeAt).toBe(now() + GRACE);
    expect(marked.get("web-a")).toBe(closeAt);
    expect(closes.pending("web-a")).toBe(true);
    await advance(GRACE - 1);
    expect(ended).toEqual([]);
    await advance(1);
    expect(ended).toEqual(["web-a"]);
    expect(closes.pending("web-a")).toBe(false);
});

test("a reopen inside the grace takes the mark off and the session is never ended", async () => {
    const { closes, marked, ended, advance } = setup();
    await closes.close("web-a");
    await advance(GRACE / 2);

    expect(await closes.reopen("web-a")).toBe(true);
    expect(marked.has("web-a")).toBe(false);
    await advance(GRACE);
    expect(ended).toEqual([]);
    // Nothing waits any more, so a second undo has nothing to take back.
    expect(await closes.reopen("web-a")).toBe(false);
});

test("a second close of a session already waiting answers the same deadline and arms nothing more", async () => {
    const { closes, advance, armed } = setup();
    const first = await closes.close("web-a");
    await advance(1_000);

    expect(await closes.close("web-a")).toBe(first);
    expect(armed()).toBe(1);
});

test("closing a session that is not there answers now, with nothing left waiting", async () => {
    const { closes, now } = setup();
    expect(await closes.close("web-gone")).toBe(now());
    expect(closes.pending("web-gone")).toBe(false);
});

test("a kill overtakes a waiting close, whose deadline then ends nothing", async () => {
    const { closes, ended, advance } = setup();
    await closes.close("web-a");
    closes.forget("web-a");

    await advance(GRACE);
    expect(ended).toEqual([]);
});

// A daemon that restarted inside the grace: the deadline is on the session, not in this run's books.
test("a deadline a listing finds is armed, and ended at once when it has already passed", async () => {
    const { closes, ended, advance, now } = setup();
    closes.notice(
        new Map([
            ["web-a", now() + 4_000],
            ["web-b", now() - 1],
        ]),
    );

    await advance(0);
    expect(ended).toEqual(["web-b"]);
    await advance(4_000);
    expect(ended).toEqual(["web-b", "web-a"]);
});

test("an undo after a restart still finds the close by its mark, as long as the deadline has not come", async () => {
    const { closes, marked, now } = setup();
    marked.set("web-a", now() + 5_000);
    marked.set("web-b", now() - 5_000);

    expect(await closes.reopen("web-a")).toBe(true);
    expect(marked.has("web-a")).toBe(false);
    expect(await closes.reopen("web-b")).toBe(false);
});

test("an ending that fails leaves the mark for the next listing to end again", async () => {
    const { closes, marked, ended, advance, failEnds } = setup();
    failEnds(true);
    await closes.close("web-a");
    await advance(GRACE);
    expect(closes.pending("web-a")).toBe(false);
    expect(marked.has("web-a")).toBe(true);

    failEnds(false);
    closes.notice(new Map(marked));
    await advance(0);
    expect(ended).toEqual(["web-a"]);
});

test("once the ending has begun, an undo is too late", async () => {
    const { closes, ended, advance, holdEnds } = setup();
    await closes.close("web-a");
    const release = holdEnds();
    await advance(GRACE);

    expect(await closes.reopen("web-a")).toBe(false);
    release();
    await advance(0);
    expect(ended).toEqual(["web-a"]);
});

// At boot, before the stale-session sweep takes every panel session anyway: a closed dev server is stopped for good
// rather than restored by the boot, and a shell, which survives restarts, keeps the rest of its grace.
test("a restart takes up the waiting closes: a panel is ended now, a shell keeps its deadline", async () => {
    const { closes, marked, ended, advance, now } = setup();
    marked.set("panel-app", now() + 5_000);
    marked.set("web-a", now() + 5_000);

    await closes.resume();
    expect(ended).toEqual(["panel-app"]);
    expect(closes.pending("web-a")).toBe(true);
    await advance(5_000);
    expect(ended).toEqual(["panel-app", "web-a"]);
});

// A window's listing read just before the Undo took the mark off still shows it: arming it again would end the very
// terminal the person brought back.
test("a listing that still shows a deadline already taken back arms nothing", async () => {
    const { closes, ended, advance } = setup();
    const closeAt = await closes.close("web-a");
    await closes.reopen("web-a");

    closes.notice(new Map([["web-a", closeAt]]));
    expect(closes.pending("web-a")).toBe(false);
    await advance(GRACE);
    expect(ended).toEqual([]);
});
