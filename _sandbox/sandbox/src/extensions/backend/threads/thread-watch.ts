import { readFileSync } from "node:fs";
import type { Worker } from "node:worker_threads";
import { startPeriodic, within } from "@intentic/base/async";
import type { Room } from "./thread-room.js";

/* WHETHER A THREAD STILL TURNS. Read without waking it: how long its loop has been idle moves on its own while it waits
 * for work, so only a thread that was busy the whole time since is asked (a ping). One that stays silent for a second is
 * looked into, and the time has to be its own doing: a machine that gives it no processor, or a disk that does not
 * answer, stops every thread of the sandbox and is nobody's fault. */

export interface WatchTiming {
    readonly everyMs: number;
    // Silent this long while computing: who runs is named.
    readonly namedMs: number;
    // Silent this long while computing: it is ended.
    readonly endedMs: number;
    // Silent this long inside a native call, which cannot be named by the debugger and often ends by itself.
    readonly blockedMs: number;
    // Silent this long for want of a processor or the disk, after which it is ended whatever it waits for.
    readonly starvedMs: number;
    // How much longer each of these is while extensions are loading, which is work every start has.
    readonly loadingTimes: number;
}

export const WATCH_TIMING: WatchTiming = { everyMs: 250, namedMs: 1_000, endedMs: 2_000, blockedMs: 3_000, starvedMs: 20_000, loadingTimes: 5 };

// How long a thread may take to answer a question V8 or the kernel answers for it. One in a loop does; one inside a
// native call does not.
const ASKED_MS = 200;
// How often what it holds in memory is read while it is well; each tick while it is silent, or once it holds a part of its
// limit that a fast leak fills up from in a second or two.
const MEMORY_EVERY_MS = 1_000;
const FILLING = 0.25;
// The part of its limit from which a silent thread is named at once, since V8 may end it before its second is up, and
// from which one that answers nothing is taken to be collecting garbage without end.
const MOSTLY_FULL = 0.5;
// The part of a silence spent computing, from which it is the thread's own.
const OWN_SHARE = 0.5;

export interface Stuck {
    // `loop`: it computes and lets nothing else run. `blocked`: it waits inside a call that stops the thread.
    // `starved`: the machine gave it no processor or no answer from the disk, for longer than anything should wait.
    // `memory`: it filled what it may hold, and is as good as over: V8 ends it, or collects without end.
    readonly kind: "loop" | "blocked" | "starved" | "memory";
    readonly culprit: string | undefined;
    readonly silentMs: number;
    readonly usedMb: number;
}

export interface WatchedRoom {
    readonly room: Room & { readonly worker: Worker };
    // The thread's number in this process, on Linux, once it said it.
    readonly task: () => string | undefined;
    readonly loading: () => boolean;
    readonly name: () => Promise<string | undefined>;
    // The one inside a call that stops the thread, or the only one a request is waiting on.
    readonly suspect: () => string | undefined;
    readonly stuck: (stuck: Stuck) => void;
    // It turned again by itself after being named.
    readonly slow: (culprit: string, silentMs: number) => void;
    readonly memory: (usedMb: number) => void;
}

export interface Watch {
    readonly pong: () => void;
    // Whether requests to it should wait: it has not turned for a moment, and may be about to be replaced.
    readonly silent: () => boolean;
    // Whose code ran when it was last looked into, while it still has not turned since.
    readonly named: () => string | undefined;
    readonly stop: () => void;
}

interface ThreadLoad {
    // Its processor time so far.
    readonly cpuMs: number;
    // `disk`: asleep where nothing wakes it but the disk or mount it waits for. `runs`: computing, or waiting its turn to.
    readonly state: "disk" | "runs" | "waits" | "unknown";
}

const TICK_MS = 10;

// The kernel's own account, which it gives whatever the thread is doing; elsewhere V8's, which a native call holds back.
const loadOf = async (worker: Worker, task: string | undefined): Promise<ThreadLoad | undefined> => {
    if (task !== undefined) {
        try {
            const stat = readFileSync(`/proc/self/task/${task}/stat`, "utf8");
            // Past the name, which may hold anything: the state is the third field, the two processor times the 14th and 15th.
            const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
            const state = fields[0] === "D" ? "disk" : fields[0] === "R" ? "runs" : "waits";
            return { cpuMs: (Number(fields[11]) + Number(fields[12])) * TICK_MS, state };
        } catch {
            // it ended meanwhile
            return undefined;
        }
    }
    // a thread that ended meanwhile has no answer either
    const used = await within(worker.cpuUsage().catch(() => undefined), ASKED_MS, undefined);
    return used === undefined ? undefined : { cpuMs: (used.user + used.system) / 1_000, state: "unknown" };
};

export const watchRoom = (watched: WatchedRoom, timing: WatchTiming = WATCH_TIMING): Watch => {
    const { room } = watched;
    const { worker } = room;
    let turnedAt = performance.now();
    let tickedAt = turnedAt;
    let idle = 0;
    let pings = 0;
    let asked = false;
    let looking = false;
    let stopped = false;
    let memoryAt = turnedAt;
    let usedMb = 0;
    // What is known of the silence under way: its processor time as it was first noticed, whose it is once named, and
    // whether it lasted long enough to be held against them. The debugger is sent in once, as it waits a second for native code.
    let silence: { readonly at: number; readonly cpuMs: number; culprit?: string | undefined; long?: boolean; sought?: boolean } | undefined;

    const turned = (at: number): void => {
        if (silence?.culprit !== undefined && silence.long === true) {
            watched.slow(silence.culprit, at - turnedAt);
        }
        turnedAt = at;
        asked = false;
        silence = undefined;
    };

    // Whether it answered: V8 does so between two instructions of a loop, but not from inside a native call.
    const readMemory = async (now: number): Promise<boolean> => {
        memoryAt = now;
        const heap = await within(worker.getHeapStatistics().catch(() => undefined), ASKED_MS, undefined);
        if (heap !== undefined && !stopped) {
            // What it holds outside V8's own heap (buffers) is held to the same limit, which V8 would not do.
            usedMb = (heap.used_heap_size + heap.external_memory) / 1_048_576;
            watched.memory(usedMb);
        }
        return heap !== undefined;
    };

    const look = async (silentMs: number): Promise<void> => {
        const since = turnedAt;
        const over = (): boolean => stopped || turnedAt !== since;
        const times = watched.loading() ? timing.loadingTimes : 1;
        const load = await loadOf(worker, watched.task());
        const answers = await readMemory(performance.now());
        if (over()) {
            return;
        }
        silence ??= { at: performance.now(), cpuMs: load?.cpuMs ?? 0 };
        const current = silence;
        const filling = usedMb >= room.limitMb * MOSTLY_FULL;
        if (answers && usedMb >= room.limitMb) {
            current.culprit ??= await watched.name();
            if (!over()) {
                watched.stuck({ kind: "memory", culprit: current.culprit, silentMs, usedMb });
            }
            return;
        }
        const ownMs = (load?.cpuMs ?? 0) - current.cpuMs;
        const computes = ownMs >= (performance.now() - current.at) * OWN_SHARE || ownMs >= timing.endedMs * 2;
        if (load?.state === "disk" || (load?.state === "runs" && !computes)) {
            // The machine's doing: waited out, and nobody named for it however long it takes.
            if (silentMs >= timing.starvedMs) {
                watched.stuck({ kind: "starved", culprit: undefined, silentMs, usedMb });
            }
            return;
        }
        if (!answers) {
            // Computing all the same: in a loop the machine left no turn to answer from, or inside native code.
            const busy = load?.state === "runs";
            if (busy && current.sought !== true && silentMs >= timing.namedMs * times) {
                current.sought = true;
                current.culprit ??= await watched.name();
            }
            if (!over() && silentMs >= (filling ? timing.endedMs : timing.blockedMs) * times) {
                const kind = busy ? "loop" : "blocked";
                watched.stuck({ kind: filling ? "memory" : kind, culprit: current.culprit ?? watched.suspect(), silentMs, usedMb });
            }
            return;
        }
        current.long = silentMs >= timing.namedMs * times;
        if (!current.long && !filling) {
            return;
        }
        current.culprit ??= await watched.name();
        if (!over() && silentMs >= timing.endedMs * times) {
            watched.stuck({ kind: "loop", culprit: current.culprit, silentMs, usedMb });
        }
    };

    const tick = (): void => {
        const now = performance.now();
        const late = now - tickedAt - timing.everyMs;
        tickedAt = now;
        if (late > timing.everyMs) {
            // This thread waited too: time that passed for everybody is held against nobody.
            turnedAt = Math.min(now, turnedAt + late);
        }
        const idleNow = worker.performance.eventLoopUtilization().idle;
        if (idleNow > idle) {
            idle = idleNow;
            turned(now);
        } else if (!asked) {
            asked = true;
            pings += 1;
            room.send({ ask: "ping", n: pings });
        }
        const silentMs = now - turnedAt;
        if (silentMs >= timing.everyMs && asked && !looking) {
            looking = true;
            void look(silentMs).finally(() => {
                looking = false;
            });
        } else if (silentMs < timing.everyMs && now - memoryAt >= (usedMb >= room.limitMb * FILLING ? 0 : MEMORY_EVERY_MS)) {
            void readMemory(now);
        }
    };

    // allow(product-polling): a thread that stopped turning says nothing about it; its idle time is read, not asked for.
    const ticking = startPeriodic({ everyMs: timing.everyMs, run: tick });
    return {
        pong: () => turned(performance.now()),
        silent: () => performance.now() - turnedAt >= timing.namedMs / 2,
        named: () => silence?.culprit,
        stop: () => {
            stopped = true;
            ticking.dispose();
        },
    };
};
