import { anySignal, sleep } from "@intentic/base/async";
import { fitsShort, type MemoryReading, type RoomJudgement, stuckWait } from "@intentic/constants/memory-room";
import type { Admission, AdmitRequest } from "./resource-budget.js";

// The queue of work the resource budget (resource-budget.ts) holds for room: each waiter naps, every look judges the
// whole queue on one reading, and a hold ends once a look admits it, its deadline passes, or (for a caller that may start
// its work short) waiting has stopped helping.

// Work held for room, in the order it asked. Every look judges the whole queue on one reading, oldest first within its
// group (fairOrder), so a waiter whose timer happens to fire first cannot take room from one that has waited longer
// (2026-10-20).
interface Waiter {
    readonly request: AdmitRequest;
    // The latest verdict on it.
    judged: RoomJudgement;
    // Ends its current nap early: set while it naps.
    wake: (() => void) | undefined;
}

// A pool of heavy commands' slots, and how many of it run at once.
export interface Lane {
    readonly pool: string;
    readonly limit: number;
}

export type Taken = { readonly at: number; readonly reading: MemoryReading };

// Where a hold ended short of room, for a caller deciding whether its work starts anyway (AdmitRequest.wait.startsShort).
export interface ShortEnding {
    readonly freeBytes: number | undefined;
    readonly needBytes: number;
    readonly reservedBytes: number;
    // Everything in the sandbox was waiting on memory (memory-room.mjs `judge`).
    readonly stalled: boolean;
    // Waiting had stopped helping (memory-room.mjs `stuckWait`): nothing admitted running or reserved, no easing.
    readonly stuck: boolean;
    // Admitted work still running here besides this request: work whose memory comes back when it ends.
    readonly running: number;
    readonly waitedMs: number;
}

export interface Holds {
    // Holds `request`, judged short once already (`first`), until a look admits it, `expired()` says its time is up, or
    // `signal` aborts; answers the last verdict.
    readonly hold: (
        request: AdmitRequest,
        first: RoomJudgement,
        until: { readonly expired: (judged: RoomJudgement) => boolean; readonly intervalMs: number; readonly signal: AbortSignal | undefined },
    ) => Promise<RoomJudgement>;
    // Lets the work already held judge the newest reading first; at once when nothing is held.
    readonly settle: () => Promise<void>;
    // Look again now; `fresh` asks a new reading, for a change the last reading cannot show (a process exited).
    readonly look: (fresh: boolean) => void;
    readonly stop: () => void;
}

/* ADMITTED WORK STILL RUNNING HERE (2026-12-08, the shinobi-society sandbox), by the process each admission named, kept
   past its reservation until that process exits: a heavy command over the room socket, whose memory, long since in the
   reading, comes back when it ends. Its reservation does not say so: it is absorbed into the reading as the command
   grows (resource-budget.ts heldOff) and gone after RESERVATION_MS, and a second build held "with nothing admitted about
   to let memory go" started beside a first still running, into a kill. What held work waits on (`holdFor`), but never
   work it runs under (a `pnpm -r typecheck` whose `vue-tsc` queues again): that cannot end before it does. */
export interface RunningWork {
    readonly add: (pid: number, lane?: Lane, start?: number) => void;
    // Admission order estimates which work still waits. Only the fd 9 slot check in queue-slots observes occupancy.
    readonly behind: (pid: number, lane: Lane) => boolean;
    // How many still run, besides the processes `except` names.
    readonly count: (except: readonly (number | undefined)[]) => number;
}
export const runningWork = (alive: (pid: number, start?: number) => boolean): RunningWork => {
    // In the order they were admitted, each with the pool it takes a slot in.
    const pids = new Map<number, { pool: string | undefined; start: number | undefined }>();
    const dropExited = (): void => {
        for (const [pid, held] of pids) {
            if (!alive(pid, held.start)) {
                pids.delete(pid);
            }
        }
    };
    return {
        add: (pid, lane, start) => {
            dropExited();
            pids.set(pid, { pool: lane?.pool, start });
        },
        behind: (pid, { pool, limit }) => {
            let before = 0;
            for (const [other, taking] of pids) {
                if (other === pid) {
                    break;
                }
                before += taking.pool === pool && alive(other, taking.start) ? 1 : 0;
            }
            return before >= limit;
        },
        count: (except) => {
            dropExited();
            return [...pids.keys()].filter((pid) => !except.includes(pid)).length;
        },
    };
};

export interface HeldBytes {
    readonly bytes: number;
    // What counted against the limit in the reading it was admitted on; undefined where no reading measured it.
    readonly countedAt: number | undefined;
}

// What `held` reservations still hold off a reading that counts `counted` against the limit: their bytes, less what the
// reading has grown by since they were admitted.
// 2026-11-17, the shinobi-society audit: a reservation was held whole for RESERVATION_MS while the work it was for already
// showed in the reading, so a cargo build counted twice and a second one within 90 s needed ~15 GiB free, not 8. The
// reading's growth is the sandbox's, not one process's, so it may be some other work's: that is still counted in the
// reading, so free memory stays what is really there. A reading that fell since (something else let go) shrinks nothing.
// (2026-12-08) The growth since a reservation's own reading is the most it and every later one can have grown, so those
// hold at least their bytes less that growth, whatever older ones hold: a build admitted beside one that had already grown
// into the reading was shrunk by the older build's growth, measured from the older admission, and other work was let
// into the room it was about to take.
export const heldOff = (held: readonly HeldBytes[], counted: number | undefined): number => {
    const whole = held.reduce((sum, reserved) => sum + reserved.bytes, 0);
    if (counted === undefined) {
        return whole;
    }
    const measured = held
        .flatMap((reserved) => (reserved.countedAt === undefined ? [] : [{ bytes: reserved.bytes, at: reserved.countedAt }]))
        .toSorted((left, right) => left.at - right.at);
    const unmeasured = whole - measured.reduce((sum, reserved) => sum + reserved.bytes, 0);
    let since = 0;
    let still = 0;
    for (let index = measured.length - 1; index >= 0; index -= 1) {
        const from = measured[index];
        if (from !== undefined) {
            since += from.bytes;
            still = Math.max(still, since - Math.max(0, counted - from.at));
        }
    }
    return unmeasured + still;
};

// A held waiter's sleep until its next look: `ms`, cut short by an abort or by a look that admitted it.
const nap = async (waiter: Waiter, ms: number, signal: AbortSignal | undefined): Promise<void> => {
    const woken = new AbortController();
    waiter.wake = () => woken.abort();
    await sleep(ms, { signal: anySignal(signal, woken.signal) });
    waiter.wake = undefined;
};

// What held work is answered once its hold ends; `stuck` when waiting had stopped helping by then.
const heldAdmission = (judged: RoomJudgement, diagnosis: string, waitedMs: number, stuck: boolean): Admission => {
    if (judged.verdict === "run") {
        return { verdict: "run", waitedMs };
    }
    const minutes = Math.max(1, Math.round(waitedMs / 60_000));
    const still = judged.diagnosis ?? diagnosis;
    const message = `${still}. This background work waited ${minutes} minute${minutes === 1 ? "" : "s"} for room and did not start: work people send gets the room first.`;
    const refused = { verdict: "refuse", message, waitedMs, diagnosis: still, stuck } as const;
    return judged.memory === undefined ? refused : { ...refused, memory: judged.memory };
};

// What a hold reads of the budget's ledger: how much admitted work still runs besides the held request (and what it runs
// under), the verdict on it now, admitting it where there is room, and the claim of its price when its caller starts it short.
export interface HoldLedger {
    readonly running: () => number;
    readonly again: () => Promise<RoomJudgement>;
    readonly claimShort: () => void;
}

// Holds work nobody waits on, told once what is short, until a look admits it or its deadline passes. Every look also asks
// whether waiting still helps (memory-room.mjs `stuckWait`): admitted work still running here (`running`, the requests
// besides this one whose process has not exited) counts as help coming, since its memory comes back when it ends. A
// caller that may start its work short (`startsShort`) is asked, once the hold ends short, whether it does: then
// `claimShort` holds its price in the ledger, so the next request does not start into the same room.
// (2026-12-26) Several holds end at one look, and each was decided on that look's free memory: eight commands started
// "anyway" in one second into room for three. So a hold that ended is judged again on what was claimed since that look,
// and goes on where one that ended beside it has started: that one's memory is worth waiting for.
export const holdFor = async (
    holds: Holds,
    request: AdmitRequest,
    { judged, diagnosis }: { readonly judged: RoomJudgement; readonly diagnosis: string },
    defaults: HoldLedger & { readonly startedAt: number; readonly now: () => number; readonly deadlineMs: number; readonly intervalMs: number },
): Promise<Admission> => {
    const { startedAt, now } = defaults;
    const wait = request.wait ?? {};
    wait.onShort?.(diagnosis, judged);
    const deadlineMs = wait.deadlineMs ?? defaults.deadlineMs;
    const stuck = stuckWait();
    let stopped = false;
    let running = 0;
    const over = (): boolean => now() - startedAt >= deadlineMs || wait.signal?.aborted === true;
    let last = judged;
    do {
        last = await holds.hold(request, last, {
            expired: (latest) => {
                running = defaults.running();
                stopped = stuck.observe({ ...latest, running }, now());
                return now() - startedAt >= deadlineMs || (wait.giveUpWhenStuck === true && stopped && fitsShort(latest));
            },
            intervalMs: wait.intervalMs ?? defaults.intervalMs,
            signal: wait.signal,
        });
        if (last.verdict !== "run" && wait.signal?.aborted !== true) {
            last = await defaults.again();
            running = defaults.running();
            stopped &&= running === 0 && last.reservedBytes === 0;
        }
    } while (last.verdict !== "run" && !stopped && !over());
    const admission = heldAdmission(last, diagnosis, now() - startedAt, stopped);
    if (admission.verdict !== "refuse" || wait.startsShort === undefined || wait.signal?.aborted === true) {
        return admission;
    }
    const ending = {
        freeBytes: last.freeBytes,
        needBytes: last.needBytes,
        reservedBytes: last.reservedBytes,
        stalled: last.stalled === true,
        stuck: stopped,
        running,
        waitedMs: admission.waitedMs,
    };
    if (!wait.startsShort(ending)) {
        return admission;
    }
    defaults.claimShort();
    return admission;
};

/* HELD WORK OF DIFFERENT FAN-OUTS TAKES TURNS FOR ROOM (2026-11-25, the shinobi-society audit). Held work was judged
   oldest first, so a parent that spawned eight children a minute before another took the first eight rooms that freed,
   and the other's first child waited behind all of them. Each look now judges the n-th waiter of every group before the
   (n+1)-th of any, the order they asked in breaking ties: work with no group (a heavy command) is a group of its own. */
export const fairOrder = <T>(items: readonly T[], groupOf: (item: T) => string | undefined): T[] => {
    const taken = new Map<string, number>();
    return items
        .map((item, index) => {
            const group = groupOf(item);
            const turn = group === undefined ? 0 : (taken.get(group) ?? 0);
            if (group !== undefined) {
                taken.set(group, turn + 1);
            }
            return { item, index, turn };
        })
        .toSorted((left, right) => left.turn - right.turn || left.index - right.index)
        .map(({ item }) => item);
};

interface HolderWatch {
    readonly start: () => void;
    readonly stop: () => void;
}

// While work is held, the processes reservations name are checked every `holderCheckMs` (0 never), so a holder that died
// frees its room (`dropGone`) and held work looks again at once.
const holderWatch = (holderCheckMs: number, dropGone: () => boolean, look: (fresh: boolean) => void): HolderWatch => {
    let timer: ReturnType<typeof setInterval> | undefined;
    return {
        start: () => {
            if (timer === undefined && holderCheckMs > 0) {
                // allow(product-polling): a holder (not our child) exiting has no event (no pidfd); only while work waits for room.
                timer = setInterval(() => {
                    if (dropGone()) {
                        look(true);
                    }
                }, holderCheckMs);
                timer.unref();
            }
        },
        stop: () => {
            clearInterval(timer);
            timer = undefined;
        },
    };
};

// The queue of held work. `take` reads (fresh, or one a second old; `forHost` while any of the work is held for the
// machine under the sandbox, whose figure is then asked for rather than read off its last heartbeat), `decide` judges and
// claims (and, where the pool is tight, has the computer's daemon judge the claim before it answers), `abandoned` lets go
// of a claim made for work whose hold ended meanwhile, `dropGone` forgets reservations whose holder exited or aged out and
// says whether any went.
export const createHolds = ({
    take,
    decide,
    abandoned,
    dropGone,
    holderCheckMs,
    onHeld,
}: {
    readonly take: (fresh: boolean, forHost: boolean) => Promise<Taken>;
    readonly decide: (request: AdmitRequest, taken: Taken) => RoomJudgement | Promise<RoomJudgement>;
    readonly abandoned?: (request: AdmitRequest) => void;
    readonly dropGone: () => boolean;
    readonly holderCheckMs: number;
    // Told when work is first held, and when the last of it leaves.
    readonly onHeld?: (held: boolean) => void;
}): Holds => {
    const queue: Waiter[] = [];
    let passing: Promise<void> | undefined;
    let again = false;
    let fresh = false;

    const judgeQueue = async (): Promise<void> => {
        do {
            again = false;
            // Taken before the read, so a change told during it asks the next read fresh rather than being cleared.
            const wantFresh = fresh;
            fresh = false;
            const taken = await take(
                wantFresh,
                queue.some((waiter) => waiter.judged.verdict !== "run" && waiter.judged.host === true),
            );
            for (const waiter of fairOrder(queue, (held) => held.request.group)) {
                // A waiter whose hold ended while an earlier one's claim was judged is not judged again.
                if (waiter.judged.verdict !== "run" && queue.includes(waiter)) {
                    const deciding = decide(waiter.request, taken);
                    const judged = deciding instanceof Promise ? await deciding : deciding;
                    if (judged.verdict === "run" && !queue.includes(waiter)) {
                        abandoned?.(waiter.request);
                        continue;
                    }
                    waiter.judged = judged;
                    if (judged.verdict === "run") {
                        waiter.wake?.();
                    }
                }
            }
        } while (again && queue.some((waiter) => waiter.judged.verdict !== "run"));
    };
    // One look at a time; a look asked during one runs once more after it, on a reading of its own.
    const pass = (): Promise<void> => {
        if (passing !== undefined) {
            again = true;
            return passing;
        }
        const running = judgeQueue().finally(() => {
            passing = undefined;
        });
        passing = running;
        return running;
    };
    const look = (wantFresh: boolean): void => {
        if (queue.length === 0) {
            return;
        }
        fresh ||= wantFresh;
        void pass()
            // a failed look is the waiter's own next look, which rethrows to its caller
            .catch(() => undefined);
    };
    const holders = holderWatch(holderCheckMs, dropGone, look);
    const leave = (waiter: Waiter): void => {
        queue.splice(queue.indexOf(waiter), 1);
        if (queue.length === 0) {
            holders.stop();
            onHeld?.(false);
        }
    };

    const hold: Holds["hold"] = async (request, first, { expired, intervalMs, signal }) => {
        const waiter: Waiter = { request, judged: first, wake: undefined };
        const over = (): boolean => expired(waiter.judged) || signal?.aborted === true;
        queue.push(waiter);
        if (queue.length === 1) {
            onHeld?.(true);
        }
        holders.start();
        try {
            // allow(product-polling): memory freeing has no push: a release or change wakes the nap at once (look), the nap is the reading's pace.
            while (waiter.judged.verdict !== "run" && !over()) {
                await nap(waiter, intervalMs, signal);
                // Whoever asked is gone: judged once more, it could be given room nothing will use.
                if (signal?.aborted !== true) {
                    await pass();
                }
            }
            return waiter.judged;
        } finally {
            leave(waiter);
        }
    };

    return {
        hold,
        settle: () => (queue.length === 0 ? Promise.resolve() : pass()),
        look,
        stop: holders.stop,
    };
};
