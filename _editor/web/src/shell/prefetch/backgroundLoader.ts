import type { WarmTask } from "./warmPlan";

// Reads what warmPlan says surfaces will want next, one thing at a time, in the browser's idle gaps.
// Self-throttling: one read in flight, gap proportional to its cost, stands aside while paused or busy.
// Failures and stalls end quietly; nothing here is user-visible.
//
// NOTHING TO DO IS NOT A BEAT (2026-12-07). Paused, or with every wish in hand, the loop waits for a change (a gate
// lifting, a cache entry moving, the plan growing) and, while a stalled wish rests, for the moment it may be tried
// again; never on a clock. It beat every second instead, in a hidden tab and on a board with nothing left to warm, and it
// read a wish again each time the cache collected it: the modules list every five minutes, and on a full board every
// card's diffs and transcripts at their own collection times, for as long as the window stayed open.

// Tuning constants for the loop's pacing.

// Floor between reads regardless of cost; keeps even a fast daemon reading as a trickle.
const MIN_GAP_MS = 250;
// Ceiling so one slow read doesn't stall the loop for long.
const MAX_GAP_MS = 4_000;
// Fraction of the last read's cost spent waiting; 1 caps request time at half the loop's wall clock.
const GAP_RATIO = 1;

// Wait between beats while yielding to a moment's work (`busy`), at most MAX_YIELDS of them in a row.
const YIELD_BEAT_MS = 1_000;
// The same for the rail's reads, which stand aside only for a screen waiting for its first answers: a second at a time, ten
// times over, was most of the while after a load in which a section is likeliest to be opened.
const RAIL_YIELD_BEAT_MS = 250;

// Caps consecutive yields to `busy`; a hung read is never timed out, so this bounds how long it blocks.
const MAX_YIELDS = 10;

// How long a wish that failed, or read cleanly but stayed unsatisfied, is set aside before another try. A failed one was
// picked again on the very next beat: at the head of the plan, one read whose backend is down kept everything behind it
// from ever being read.
const STALL_RETRY_MS = 60_000;

// How many of the rail's reads go out together. Each is a short answer to a page of its own, and one after another with a
// rest between them the two dozen took some twenty seconds after a load, which is when most sections are first opened.
const RAIL_AT_ONCE = 3;

// Consecutive failures treated as the daemon being unreachable, not one bad file.
const FAILURE_STREAK = 3;
// How long the loader stands down after a failure streak.
const COOL_OFF_MS = 30_000;

// `paused` describes the session (nobody looking, daemon down, cooling off); `busy` describes this
// moment (a click or stream in flight), for the wish that would be read next. Different timescales, kept separate.
export interface LoaderGates {
    readonly paused: () => boolean;
    readonly busy: (task: WarmTask) => boolean;
}

// How a wait for a change ended: something moved, or the time it was given ran out first.
export type PaceChange = "changed" | "elapsed";

// Injected so tests can drive the loop without real timers. `now` is used only for durations.
export interface LoaderPace {
    readonly idle: () => Promise<void>;
    readonly wait: (ms: number) => Promise<void>;
    readonly now: () => number;
    // Resolves at the next change that could hand the loop something to do (a gate, the plan, a cache entry) or, given
    // `ms`, once that long has passed, whichever is first. Without `ms`, nothing changing means it never resolves.
    readonly change: (ms?: number) => Promise<PaceChange>;
}

// What one beat did, for tests and debug counters only, never shown to the user.
// `stalled` is a read that answered but left the wish unsatisfied, not counted as a plain read.
export interface LoaderBeat {
    readonly outcome: "read" | "stalled" | "failed" | "idle" | "paused" | "yielded";
    readonly key?: string;
}

// Gap after a read: proportional to its cost, clamped to [MIN_GAP_MS, MAX_GAP_MS]. Exported so tests
// reuse this arithmetic instead of duplicating it.
const gapAfter = (elapsedMs: number): number => Math.min(MAX_GAP_MS, Math.max(MIN_GAP_MS, elapsedMs * GAP_RATIO));

// A wish's question to the cache; one that throws (cache torn down) answers yes, the default that reads nothing.
const askCache = (question: () => boolean): boolean => {
    try {
        return question();
    } catch {
        return true;
    }
};

const inHand = (task: WarmTask): boolean => askCache(task.have);

// Whether the entry a wish fills is in the cache at all, fresh or invalidated; one that cannot say is taken as there.
const inCache = (task: WarmTask): boolean => askCache(() => task.cached?.() ?? true);

// What a wish still asks of this run: not in hand, and not one it already read whose entry the cache has since let go.
// A collected entry was dropped to free memory, not because it changed, so reading it again would be a read on the
// cache's clock; an invalidated one is still there, marked by whatever said it changed, and is read again.
const wanted = (task: WarmTask, satisfied: ReadonlySet<string>): boolean => !inHand(task) && !(satisfied.has(task.key) && !inCache(task));

// What to read next, nothing when every wish is in hand: one wish, or a few of the rail's together.
// Linear scan each beat over a plan bounded at PLAN_LIMIT; cheap even past hundreds of satisfied wishes,
// and lets a wish gone cold again be picked up without notice. `resting` maps the key of a wish that stalled or failed to
// when it was set aside.
// A section's read had once waits behind everything never had: its answer is still there to draw from, only marked as
// moved, and one that moves every few seconds (the review, while agents write) would otherwise be read over and over at
// the head of the plan with the board's cards behind it.
const nextTasks = (
    plan: readonly WarmTask[],
    resting: ReadonlyMap<string, number>,
    satisfied: ReadonlySet<string>,
    now: number,
): readonly WarmTask[] => {
    const due = (task: WarmTask): boolean => {
        const restedAt = resting.get(task.key);
        return (restedAt === undefined || now - restedAt >= STALL_RETRY_MS) && wanted(task, satisfied);
    };
    const unread = (task: WarmTask): boolean => task.band === `rail` && !satisfied.has(task.key) && due(task);
    const first = plan.find((task) => (task.band === `rail` ? unread(task) : due(task))) ?? plan.find(due);
    if (first === undefined) {
        return [];
    }
    return unread(first) ? plan.filter(unread).slice(0, RAIL_AT_ONCE) : [first];
};

// How long until the soonest wish set aside and still wanted may be tried again; undefined while none rests.
const nextRetryIn = (
    plan: readonly WarmTask[],
    resting: ReadonlyMap<string, number>,
    satisfied: ReadonlySet<string>,
    now: number,
): number | undefined => {
    const due = plan.flatMap((task) => {
        const restedAt = resting.get(task.key);
        return restedAt === undefined || !wanted(task, satisfied) ? [] : [restedAt + STALL_RETRY_MS - now];
    });
    return due.length === 0 ? undefined : Math.max(0, Math.min(...due));
};

// Waits until the loop has something it may do: not paused, and a wish wanted (`work`) or a rested one due again
// (`retryIn`, the only time it arms, and never while paused). A change that leaves nothing to do is answered by these
// checks alone, without a beat: a busy cache moves often, and a window hiding is no reason to wake.
const untilWork = async (
    pace: LoaderPace,
    paused: () => boolean,
    stopped: () => boolean,
    work: () => boolean,
    retryIn: () => number | undefined,
): Promise<void> => {
    for (;;) {
        const how = await pace.change(paused() ? undefined : retryIn());
        if (stopped() || (!paused() && (how === `elapsed` || work()))) {
            return;
        }
    }
};

// Files a read that answered, checked here rather than trusted: did it satisfy the wish? In hand, it is satisfied for the
// rest of the run; still wanted, it rests from `now`.
const filed = (task: WarmTask, resting: Map<string, number>, satisfied: Set<string>, now: number): LoaderBeat => {
    if (inHand(task)) {
        resting.delete(task.key);
        satisfied.add(task.key);
        return { outcome: `read`, key: task.key };
    }
    resting.set(task.key, now);
    return { outcome: `stalled`, key: task.key };
};

// Runs until `stopped()`; the caller owns starting and stopping one loader per session. Never rejects:
// every failure inside is a warm that didn't happen, with no caller to act on it.
export const runBackgroundLoader = async (
    plan: () => readonly WarmTask[],
    gates: LoaderGates,
    pace: LoaderPace,
    stopped: () => boolean,
    // Called every beat, synchronously; must not throw.
    onBeat: (beat: LoaderBeat) => void = () => undefined,
): Promise<void> => {
    let failures = 0;
    let yields = 0;
    // Wishes that stalled or failed and when each was set aside; never pruned, plan size already bounds it.
    const resting = new Map<string, number>();
    // Every wish this run has had in hand, so one the cache collected afterwards is not read again for that alone.
    const satisfied = new Set<string>();
    // allow(product-polling): a rate limit: background prefetch paced into the browser's idle gaps, cooling off after a failure streak; with nothing to read it waits on a change, not a beat
    while (!stopped()) {
        // Idle first, always: this beat runs in a gap the browser offered, not mid-frame.
        await pace.idle();
        if (stopped()) {
            return;
        }
        const due = (): readonly WarmTask[] => nextTasks(plan(), resting, satisfied, pace.now());
        const retryIn = (): number | undefined => nextRetryIn(plan(), resting, satisfied, pace.now());
        if (gates.paused()) {
            onBeat({ outcome: `paused` });
            await untilWork(pace, gates.paused, stopped, () => true, retryIn);
            continue;
        }
        const tasks = due();
        const [task] = tasks;
        if (task === undefined) {
            yields = 0;
            onBeat({ outcome: `idle` });
            await untilWork(pace, gates.paused, stopped, () => due().length > 0, retryIn);
            continue;
        }
        if (gates.busy(task) && yields < MAX_YIELDS) {
            yields += 1;
            onBeat({ outcome: `yielded` });
            await pace.wait(task.band === `rail` ? RAIL_YIELD_BEAT_MS : YIELD_BEAT_MS);
            continue;
        }
        yields = 0;
        const started = pace.now();
        const answered = await Promise.all(
            tasks.map((one) =>
                one.read().then(
                    () => true,
                    () => false,
                ),
            ),
        );
        if (stopped()) {
            return;
        }
        const now = pace.now();
        for (const [index, one] of tasks.entries()) {
            if (answered[index] === true) {
                failures = 0;
                onBeat(filed(one, resting, satisfied, now));
            } else {
                failures += 1;
                resting.set(one.key, now);
                onBeat({ outcome: `failed`, key: one.key });
            }
        }
        if (failures >= FAILURE_STREAK) {
            failures = 0;
            await pace.wait(COOL_OFF_MS);
            continue;
        }
        // A read that answered and a lone failure pace off alike; only a streak means the daemon is down.
        await pace.wait(gapAfter(pace.now() - started));
    }
};

// The real, browser-driven pace.

// Safari has no requestIdleCallback; this timeout stands in for it.
const IDLE_FALLBACK_MS = 200;

const whenIdle = (): Promise<void> =>
    new Promise((resolve) => {
        if (window.requestIdleCallback === undefined) {
            window.setTimeout(resolve, IDLE_FALLBACK_MS);
            return;
        }
        window.requestIdleCallback(() => resolve());
    });

// What tells the pace something changed: `subscribe(wake)` calls `wake` at each change until the stop it returns is called.
export type ChangeFeed = (wake: () => void) => () => void;

const changeOn =
    (subscribe: ChangeFeed) =>
    (ms?: number): Promise<PaceChange> =>
        new Promise((resolve) => {
            let settled = false;
            let timer: number | undefined;
            let stop: () => void = () => undefined;
            const settle = (how: PaceChange): void => {
                if (settled) {
                    return;
                }
                settled = true;
                stop();
                window.clearTimeout(timer);
                resolve(how);
            };
            stop = subscribe(() => settle(`changed`));
            if (settled) {
                stop();
                return;
            }
            if (ms !== undefined) {
                // allow(product-polling): one-shot, armed only while a stalled wish rests, at the moment it may be tried again
                timer = window.setTimeout(() => settle(`elapsed`), ms);
            }
        });

/** The browser's pace, woken by `subscribe` at each change that could hand the loop something to do. */
export const browserPace = (subscribe: ChangeFeed): LoaderPace => ({
    idle: whenIdle,
    wait: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
    now: () => performance.now(),
    change: changeOn(subscribe),
});
