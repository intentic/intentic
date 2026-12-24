import { SingleFlight } from "@intentic/base/async";
import { onMachineWoke } from "../seams/sleep/machine-woke.js";

/* A PASS THAT RUNS WHEN SOMETHING CHANGES, NOT ON THE NEXT TICK. The resume pass and the automations pass each walked
   everything on an interval (5 s, 30 s), so whatever an event had just made due waited for the next beat: a context
   overflow "fired at once" fired up to five seconds later, a booked send kept its minute plus a beat (2026-10-20). Here
   a pass runs on three things: a nudge from an event that may have made something due, a timer armed for the soonest
   instant the last pass knew something falls due, and a slow backstop interval for anything an event missed. Every run
   is one pass at a time, as before: a call while a pass runs joins it. A nudge that arrives while a pass runs asks for
   one more pass after it, since that pass may have read the state before the event changed it.

   NO BACKSTOP AT ALL (2026-12-07). A caller whose every change is nudged and whose every future instant is reported
   leaves `backstopMs` out: then an idle pass arms nothing but the timer for the soonest instant, however far off (a
   delay past setTimeout's ceiling waits out the ceiling and arms again), and a sandbox with nothing due wakes for
   nothing.

   A BACKSTOP ONLY WHILE SOMETHING IS THERE TO MISS (2026-12-07). A caller whose events can only be missed for what it
   already holds (the resume pass: a held turn's later move may go unannounced, but every hold is recorded by an event it
   hears) names that with `backstopWhile`, read after every pass: the backstop beats while it answers true and is taken
   down when a pass leaves nothing held, so a sandbox holding nothing wakes for nothing, and the next event re-arms it.

   A MACHINE THAT SLEPT IS AN EVENT (2026-12-24). The due timer runs on the monotonic clock, which stands still while the
   machine sleeps, so on its own it rings the whole sleep late: a started pass runs once the machine is heard waking, which
   reads the wall clock again. */

export interface NudgedPassOptions {
    // The backstop: a pass at least this often whatever was heard, for an event that can be missed. Absent, there is
    // none: every change must nudge and every future instant must be reported.
    readonly backstopMs?: number | undefined;
    // Whether the backstop is wanted now, read after every pass of a started pass: it beats while this answers true and
    // is taken down while it answers false. Absent, it beats for as long as the pass is started.
    readonly backstopWhile?: () => boolean;
    // How long a nudge waits before its pass runs, so a burst of events (a turn settling sends several) is one pass.
    readonly settleMs?: number;
    // The least a due timer waits, so an instant that stays in the past (a hold the pass does not fire after all) costs
    // one pass a second at most, never a hot loop.
    readonly floorMs?: number;
    readonly failed: (error: Error) => void;
}

// What a pass reports as it runs: an instant (epoch ms) at which something it walked falls due.
export type DueAt = (at: number) => void;

export interface NudgedPass {
    // One pass; a call while a pass still runs joins that pass. `now` is the pass's clock, for tests.
    readonly run: (now?: number) => Promise<void>;
    // A pass soon, or once more right after the one running; repeated nudges before it runs are one pass.
    readonly nudge: () => void;
    readonly start: () => void;
    readonly stop: () => void;
}

const SETTLE_MS = 100;
const FLOOR_MS = 1_000;
// How long a pass that threw waits to run again. Without a backstop nothing else would: a pass that failed before it
// reported an instant (a manifest read refused for a moment) armed no timer, and the next pass waited for an unrelated
// event (2026-12-07, when the automations scheduler gave up its thirty-second backstop).
export const FAILED_RETRY_MS = 30_000;
// setTimeout's ceiling (a signed 32-bit count of ms): a longer delay fires at once, so a later instant is waited for in
// stretches of this.
export const TIMER_CEILING_MS = 2 ** 31 - 1;

const unrefd = (timer: NodeJS.Timeout): NodeJS.Timeout => {
    timer.unref();
    return timer;
};

// The backstop's beat: up while a started pass wants it (`backstopWhile`), down otherwise.
const backstopBeat = ({ backstopMs, backstopWhile }: Pick<NudgedPassOptions, "backstopMs" | "backstopWhile">, fire: () => void) => {
    let beat: NodeJS.Timeout | undefined;
    return {
        // Whether it beats now, so a due instant past it may be left to it.
        beating: (): boolean => beat !== undefined,
        set: (started: boolean): void => {
            const wanted = started && backstopMs !== undefined && (backstopWhile?.() ?? true);
            if (wanted && beat === undefined) {
                // allow(product-polling): the backstop of a caller that asked for one, for a change no event announces, only while the caller holds something such a change could move (backstopWhile).
                beat = unrefd(setInterval(fire, backstopMs));
            } else if (!wanted && beat !== undefined) {
                clearInterval(beat);
                beat = undefined;
            }
        },
    };
};

// The one timer for the nearest instant that falls due. It may ring a moment early, and a pass run then would find its
// instant not yet come and leave it to the backstop: it waits out the rest first. An instant already past waits `lateMs`.
const dueTimer = (fire: () => void) => {
    let timer: NodeJS.Timeout | undefined;
    return {
        set: (at: number, lateMs: number): void => {
            const ring = (): void => {
                const left = at - Date.now();
                timer = left > 0 ? unrefd(setTimeout(ring, Math.min(left, TIMER_CEILING_MS))) : undefined;
                if (timer === undefined) {
                    fire();
                }
            };
            timer = unrefd(setTimeout(ring, at > Date.now() ? Math.min(at - Date.now(), TIMER_CEILING_MS) : lateMs));
        },
        clear: (): void => {
            clearTimeout(timer);
            timer = undefined;
        },
    };
};

export const nudgedPass = (pass: (now: number, due: DueAt) => Promise<void>, options: NudgedPassOptions): NudgedPass => {
    const settleMs = options.settleMs ?? SETTLE_MS;
    const floorMs = options.floorMs ?? FLOOR_MS;
    const passes = new SingleFlight<"pass", void>();
    let started = false;
    const backstop = backstopBeat(options, () => fire());
    let soon: NodeJS.Timeout | undefined;
    const due = dueTimer(() => fire());
    // A nudge heard while a pass ran: that pass may have read the state before the event, so one more follows it.
    let again = false;
    let unhearWoke: (() => void) | undefined;

    // Only a started pass arms its own timers: a test driving `run` with its own clock gets none.
    const armDue = (instants: readonly number[], passNow: number): void => {
        due.clear();
        if (!started || instants.length === 0) {
            return;
        }
        const at = Math.min(...instants);
        // A due past a beating backstop is the backstop's: setTimeout's ceiling is never reached, and nothing is lost.
        if (backstop.beating() && options.backstopMs !== undefined && at - Date.now() >= options.backstopMs) {
            return;
        }
        // An instant already past waits the floor, unless it fell due while the pass that reported it ran (after that pass's
        // clock): no pass has looked at it yet, so it is owed one at once, not a floor late. A slow pass under load used to
        // cost a moment due inside it a whole second (2026-10-21).
        due.set(at, at > passNow ? settleMs : floorMs);
    };
    const run = (now: number = Date.now()): Promise<void> =>
        passes.run("pass", async () => {
            const instants: number[] = [];
            try {
                await pass(now, (at) => instants.push(at));
            } catch (error) {
                // allow(product-polling): a retry after a failed pass, the one thing no event announces; armed only by a failure.
                instants.push(Date.now() + FAILED_RETRY_MS);
                throw error;
            } finally {
                // The backstop first: a due instant past it is left to it only while it beats.
                backstop.set(started);
                armDue(instants, now);
                // By the timer, not at once: this pass is still the one in flight until its promise settles.
                if (again && started) {
                    schedule();
                }
                again = false;
            }
        });
    const fire = (): void => {
        void run().catch(options.failed);
    };
    function schedule(): void {
        soon ??= unrefd(
            setTimeout(() => {
                soon = undefined;
                fire();
            }, settleMs),
        );
    }
    // Only a started pass hears nudges, as only it arms timers: one a test drives by `run` stays on the test's clock.
    const nudge = (): void => {
        if (!started) {
            return;
        }
        if (passes.joined("pass") === undefined) {
            schedule();
        } else {
            again = true;
        }
    };

    return {
        run,
        nudge,
        start: () => {
            if (started) {
                return;
            }
            started = true;
            // No pass at start: the first comes with the first event, due instant or backstop, as the interval's did.
            backstop.set(true);
            unhearWoke = onMachineWoke(nudge);
        },
        stop: () => {
            started = false;
            unhearWoke?.();
            backstop.set(false);
            due.clear();
            clearTimeout(soon);
            soon = undefined;
        },
    };
};
