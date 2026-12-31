import type { Worker } from "node:worker_threads";
import { createBackoff, keyedLock, within } from "@intentic/base/async";
import { opt } from "../../../opt.js";
import { unitRunningOn } from "./thread-culprit.js";
import { openRoom, type Room, type RoomEnd, type RoomOptions } from "./thread-room.js";
import { type Stuck, type Watch, WATCH_TIMING, type WatchTiming, watchRoom } from "./thread-watch.js";
import { dirOf, type FromThread, type ThreadStart, type ThreadUnit } from "./thread-wire.js";
import { pathsOf, type UnitPaths } from "./unit-paths.js";

/* WHERE EACH EXTENSION RUNS, AND WHO PAYS WHEN ONE FAILS. Extensions the image carries share a thread, since a thread for
 * each costs three times the memory and most never fail. One whose code came from elsewhere has a thread of its own, and
 * so has one that failed the others: it is named, moved out, and the shared thread comes back without it. What fails on
 * its own as well is switched off until the owner starts it again or its code changes. Runs on the host process's main
 * thread, which loads none of their code, so nothing an extension does stops this. */

// Connections to chat and mail services share a thread of their own: a change or a fault in some panel's backend would
// otherwise drop them all, and coming back costs each a new sign-in with its service.
const BACKENDS = "backends";
const CONNECTIONS = "connections";

export type Home = "pool" | "thread" | "process";

export interface Since {
    readonly at: number;
    readonly why: string;
}

// What is remembered of an extension that had to leave the shared thread (extension-homes.ts keeps it on disk).
export interface Placement {
    readonly home: Exclude<Home, "pool">;
    // Absent for one that was never in the shared thread, its code not being the image's.
    readonly movedOut?: Since | undefined;
    readonly off?: Since | undefined;
}

export interface WantedUnit {
    readonly unit: ThreadUnit;
    // Changes with anything its code is started with; the same one again is left running.
    readonly key: string;
    // Its code did not come with the image.
    readonly outside: boolean;
    readonly placed?: Placement | undefined;
}

export interface UnitStatus {
    readonly id: string;
    readonly kind: ThreadUnit["kind"];
    readonly state: "starting" | "running" | "error";
    readonly detail?: string;
    readonly runsIn: Home;
    readonly movedOut?: Since;
    readonly off?: Since;
    // How often it was started again without being asked to, and since when it is in this state.
    readonly restarts: number;
    readonly since: number;
    // The errors of its own it never caught.
    readonly strays?: { readonly count: number; readonly at: number; readonly message: string };
}

export interface HostTiming {
    // How long an activation has, and how long at most when the thread has other work or the machine is slow.
    readonly startMs: number;
    readonly startMaxMs: number;
    // Within which failures are counted together, and how many on its own switch an extension off.
    readonly countedMs: number;
    readonly failuresAlone: number;
    readonly strays: number;
    readonly slow: number;
    readonly retryMs: number;
    readonly watch: WatchTiming;
}

export const HOST_TIMING: HostTiming = {
    startMs: 15_000,
    startMaxMs: 60_000,
    countedMs: 10 * 60_000,
    failuresAlone: 2,
    strays: 5,
    slow: 3,
    retryMs: 1_000,
    watch: WATCH_TIMING,
};

// What V8 may hold for a thread. The image's thirteen backends together held 111 MB.
const SHARED_MB = 768;
const ALONE_MB = 512;
// From this much of it, who holds what is asked, and from this much the largest holder is moved out before V8 ends all.
const MEMORY_ASKED = 0.5;
const MEMORY_FULL = 0.8;
// The part of what was sampled one extension has to hold to be the one that filled it.
const HOLDS_MOST = 0.5;
// And of what the thread may hold: what is full may be mostly garbage, and the largest of small holders did not fill it.
const HOLDS_ENOUGH = 0.2;

interface Unit {
    wanted: WantedUnit;
    // The shared thread it belongs to while it may share one.
    pool: string;
    home: Home;
    movedOut?: Since | undefined;
    off?: Since | undefined;
    state: UnitStatus["state"];
    detail?: string | undefined;
    room?: LiveRoom | undefined;
    since: number;
    restarts: number;
    strays?: UnitStatus["strays"];
    // When each stray error, each time it held the others up, and each failure on its own was.
    readonly strayAt: number[];
    readonly slowAt: number[];
    readonly failedAt: number[];
    late?: NodeJS.Timeout | undefined;
    retry?: NodeJS.Timeout | undefined;
    readonly ladder: ReturnType<typeof createBackoff>;
}

// What a thread was given, by id: whether its code can be let go of without the thread, once it said.
interface Tenant {
    readonly key: string;
    readonly paths: UnitPaths;
    stoppable: boolean;
}

export interface LiveRoom {
    readonly group: string;
    readonly room: Room;
    readonly tenants: Map<string, Tenant>;
    // Every id it was given, in order (blocking-calls.ts numbers them so).
    readonly numbered: string[];
    readonly stopping: Map<string, () => void>;
    watch?: Watch | undefined;
    task?: string | undefined;
    ready: boolean;
    // When something in it last finished starting.
    progressAt: number;
    holders: readonly { readonly id: string; readonly bytes: number }[];
    // Who called process.exit on it, and why it was ended, for the requests it takes with it.
    exiting?: { readonly id: string | undefined; readonly code: number } | undefined;
    endedWhy?: string | undefined;
    // Who it ended for, whose own requests are not asked again: the same one could do the same to the next thread.
    culprit?: string | undefined;
    // Aborted as it ends. A thread stopped inside a native call keeps its sockets open until that call returns, so the
    // requests on it are cut from here.
    readonly over: AbortController;
}

export interface ThreadHostDeps {
    readonly host: ThreadStart["host"];
    readonly dir: string;
    readonly changed: () => void;
    readonly log: (line: string) => void;
    // A line a hosted process printed.
    readonly out: (id: string, text: string) => void;
    // A thread that could not even load the host's own program: nothing this host starts would run.
    readonly unable: (detail: string) => void;
    readonly timing?: HostTiming;
    readonly open?: (options: RoomOptions) => Room;
}

export type Where =
    | { readonly at: "room"; readonly room: LiveRoom }
    | { readonly at: "wait" }
    | { readonly at: "refused"; readonly status: number; readonly why: string };

export interface ThreadHost {
    // Whether any thread got as far as serving.
    readonly able: () => boolean;
    // The whole set it should run now. Resolves once what left is gone and what came is told to start.
    readonly apply: (wanted: readonly WantedUnit[]) => Promise<void>;
    readonly statuses: () => UnitStatus[];
    readonly where: (id: string) => Where;
    // Resolves at the next change of anything `where` answers.
    readonly moved: () => Promise<void>;
    // The owner's yes to one that was switched off. False when nothing by that id is.
    readonly startAgain: (id: string) => boolean;
    readonly rooms: () => readonly LiveRoom[];
    // Whether a thread told to end is still inside a native call: this process could not end until that call does.
    readonly lingers: () => boolean;
    readonly end: () => Promise<void>;
}

export const createThreadHost = (deps: ThreadHostDeps): ThreadHost => {
    const timing = deps.timing ?? HOST_TIMING;
    const open = deps.open ?? openRoom;
    const units = new Map<string, Unit>();
    const rooms = new Map<string, LiveRoom>();
    // One change at a time per thread: a reload, a fault and a move never open or empty the same one together.
    const inTurn = keyedLock<string>();
    // Threads told to end, until they did.
    const lingering = new Set<Room>();
    let ended = false;
    // Whether any thread ever got as far as listening: before that, what fails is this host and not an extension.
    let able = false;
    let splits = 0;
    // When a shared thread ended with nobody to name for it.
    const unnamedAt: number[] = [];
    let wake = Promise.withResolvers<void>();

    const changed = (): void => {
        const woken = wake;
        wake = Promise.withResolvers<void>();
        woken.resolve();
        deps.changed();
    };

    const recent = (times: number[], now = Date.now()): number => {
        times.push(now);
        while ((times[0] ?? now) < now - timing.countedMs) {
            times.shift();
        }
        return times.length;
    };

    const groupOf = (unit: Unit): string => (unit.home === "pool" ? unit.pool : `alone:${unit.wanted.unit.id}`);
    // A process the manifest declares has its own command for running as a process, which the daemon starts.
    const runsHere = (unit: Unit): boolean => !(unit.home === "process" && unit.wanted.unit.kind === "process");
    const become = (unit: Unit, state: Unit["state"], detail?: string): void => {
        unit.state = state;
        unit.detail = detail;
        unit.since = Date.now();
        changed();
    };

    const closeRoom = async (live: LiveRoom): Promise<void> => {
        rooms.delete(live.group);
        live.watch?.stop();
        await live.room.end();
        lingering.add(live.room);
        live.over.abort();
    };

    const settle = (group: string): Promise<void> =>
        inTurn(group, async () => {
            if (ended) {
                return;
            }
            const wanted = [...units.values()].filter((unit) => groupOf(unit) === group && unit.off === undefined && unit.retry === undefined && runsHere(unit));
            let live = rooms.get(group);
            if (live !== undefined) {
                const staying = new Set(wanted.filter((unit) => unit.room === live && live?.tenants.get(unit.wanted.unit.id)?.key === unit.wanted.key).map((unit) => unit.wanted.unit.id));
                const leaving = [...live.tenants].filter(([id]) => !staying.has(id));
                // Code that handed back no way to stop it goes only with its thread; and what is to run in a process of its
                // own from now on, or no longer, cannot go on where it is.
                if (wanted.length === 0 || live.room.kind !== kindOf(wanted) || leaving.some(([, tenant]) => !tenant.stoppable)) {
                    await closeRoom(live);
                    live = undefined;
                } else if (leaving.length > 0) {
                    await stopTenants(live, leaving.map(([id]) => id));
                }
            }
            const starting = wanted.filter((unit) => live === undefined || unit.room !== live || live.tenants.get(unit.wanted.unit.id)?.key !== unit.wanted.key);
            if (starting.length > 0 && !ended) {
                startIn(live ?? openFor(group, starting), starting);
            }
        });

    // Under the deadlines the thread itself keeps; one that says nothing is not waited for longer than those.
    const stopTenants = async (live: LiveRoom, ids: readonly string[]): Promise<void> => {
        const key = ids.join(" ");
        const stopped = new Promise<void>((resolve) => live.stopping.set(key, resolve));
        live.room.send({ ask: "stop", ids });
        await within(stopped, timing.startMs, undefined);
        live.stopping.delete(key);
        for (const id of ids) {
            live.tenants.delete(id);
        }
    };

    const openFor = (group: string, tenants: readonly Unit[]): LiveRoom => {
        for (const room of lingering) {
            if (room.gone()) {
                lingering.delete(room);
            }
        }
        const shared = tenants.every((unit) => unit.home === "pool");
        const live: LiveRoom = {
            group,
            room: open({
                kind: kindOf(tenants),
                name: group,
                shared,
                limitMb: shared ? SHARED_MB : ALONE_MB,
                host: deps.host,
                dir: deps.dir,
                said: (message) => hear(live, message),
                over: (end) => over(live, end),
            }),
            tenants: new Map(),
            numbered: [],
            stopping: new Map(),
            ready: false,
            progressAt: Date.now(),
            holders: [],
            over: new AbortController(),
        };
        rooms.set(group, live);
        const { worker } = live.room;
        if (worker !== undefined) {
            live.watch = watchRoom(watchedOf(live, worker), timing.watch);
        }
        return live;
    };

    const tenantsOf = (live: LiveRoom): Unit[] => [...units.values()].filter((unit) => unit.room === live);

    const watchedOf = (live: LiveRoom, worker: Worker) => ({
        room: { ...live.room, worker },
        task: () => live.task,
        loading: () => !live.ready || tenantsOf(live).some((unit) => unit.state === "starting"),
        name: async () => (live.room.shared ? unitRunningOn(worker.threadId, [...live.tenants.values()].map((tenant) => tenant.paths)) : live.numbered.at(-1)),
        stuck: (stuck: Stuck) => {
            const why = {
                loop: `it kept its thread busy for ${seconds(stuck.silentMs)} without letting anything else run`,
                blocked: `it waited ${seconds(stuck.silentMs)} inside a call that stops the whole thread`,
                memory: `it filled the memory it may use (${String(Math.round(stuck.usedMb))} of ${String(live.room.limitMb)} MB) and stopped answering`,
                starved: `its thread did not answer for ${seconds(stuck.silentMs)}`,
            }[stuck.kind];
            const faulty = stuck.kind !== "starved";
            endFaulty(live, faulty ? (stuck.culprit ?? suspectOf(live)) : undefined, why, faulty);
        },
        slow: (culprit: string, silentMs: number) => {
            const unit = units.get(culprit);
            deps.log(`[${culprit}] kept its thread busy for ${seconds(silentMs)}`);
            if (unit?.room === live && live.room.shared && recent(unit.slowAt) >= timing.slow) {
                void moveOut(unit, `it kept the other extensions waiting ${String(timing.slow)} times, last for ${seconds(silentMs)}`);
            }
        },
        memory: (usedMb: number) => measured(live, usedMb),
    });

    // The one inside a call that stops the thread, or the only one whose request it had begun: what the thread said of itself
    // for when nothing names who it was.
    const suspectOf = ({ room, numbered }: LiveRoom): string | undefined => numbered[room.inside() - 1] ?? numbered[room.atWork() - 1];

    const measured = (live: LiveRoom, usedMb: number): void => {
        const { shared, limitMb } = live.room;
        if (usedMb < limitMb * MEMORY_ASKED) {
            return;
        }
        if (shared && usedMb < limitMb) {
            const holder = mostHeld(live);
            const unit = holder === undefined ? undefined : units.get(holder);
            if (unit?.room === live && usedMb >= limitMb * MEMORY_FULL) {
                const tenant = live.tenants.get(unit.wanted.unit.id);
                if (tenant !== undefined) {
                    // What it holds outlives its deactivate, so the thread goes with it and the others start on a new one.
                    tenant.stoppable = false;
                }
                void moveOut(unit, `it filled the memory the extensions share (${String(Math.round(usedMb))} MB)`);
                return;
            }
            live.room.send({ ask: "holders" });
            return;
        }
        // A silent one is looked into first (thread-watch.ts), which names it better.
        if (usedMb >= limitMb && live.watch?.silent() !== true) {
            endFaulty(live, mostHeld(live) ?? suspectOf(live), `it used ${String(Math.round(usedMb))} MB of memory, over its limit of ${String(limitMb)} MB`);
        }
    };

    // Whoever holds most of what was sampled, when anyone does.
    const mostHeld = (live: LiveRoom): string | undefined => {
        const [first] = live.holders;
        const all = live.holders.reduce((sum, { bytes }) => sum + bytes, 0);
        return first !== undefined && first.bytes > all * HOLDS_MOST && first.bytes > live.room.limitMb * 1_048_576 * HOLDS_ENOUGH ? first.id : undefined;
    };

    const startIn = (live: LiveRoom, starting: readonly Unit[]): void => {
        for (const unit of starting) {
            const { id } = unit.wanted.unit;
            unit.room = live;
            live.tenants.set(id, { key: unit.wanted.key, paths: pathsOf(id, dirOf(unit.wanted.unit)), stoppable: false });
            live.numbered.push(id);
            unit.state = "starting";
            unit.detail = undefined;
            unit.since = Date.now();
            unit.late = setTimeout(() => judgeLate(live, unit), timing.startMs);
        }
        live.room.send({ ask: "start", units: starting.map((unit) => unit.wanted.unit) });
        changed();
    };

    // Its time is up, which is its own fault only while the thread turns and the others are through: a slow machine makes
    // all of them late, and moving them all out would cost it the most memory when it has the least.
    const judgeLate = (live: LiveRoom, unit: Unit): void => {
        if (unit.room !== live || unit.state !== "starting") {
            return;
        }
        const waited = Date.now() - unit.since;
        const excused = !live.ready || live.watch?.silent() === true || Date.now() - live.progressAt < timing.startMs / 3;
        if (excused && waited < timing.startMaxMs) {
            // allow(product-polling): a deadline given once more, up to startMaxMs; a start that ends sooner says so and clears it.
            unit.late = setTimeout(() => judgeLate(live, unit), timing.startMs / 3);
            return;
        }
        const why = `it did not finish starting within ${seconds(waited)}`;
        if (!live.room.shared) {
            endFaulty(live, unit.wanted.unit.id, why);
            return;
        }
        // Left behind rather than let go of with the thread: it waits for something, and the others run.
        live.room.send({ ask: "abandon", id: unit.wanted.unit.id });
        live.tenants.delete(unit.wanted.unit.id);
        void moveOut(unit, why);
    };

    // Out of the shared thread and onto a place of its own, which its code keeps until it changes.
    const moveOut = async (unit: Unit, why: string, home: Placement["home"] = "thread"): Promise<void> => {
        if (unit.home === home || unit.home === "process") {
            return;
        }
        const from = groupOf(unit);
        const wasShared = unit.home === "pool";
        unit.home = home;
        unit.movedOut = { at: Date.now(), why };
        unit.restarts += 1;
        detach(unit);
        deps.log(`[${unit.wanted.unit.id}] now runs ${home === "thread" ? "on a thread of its own" : "in a process of its own"}: ${why}`);
        become(unit, "starting");
        if (wasShared) {
            // Its old copy ends before the new one starts: two of it would do its work twice.
            await settle(from);
        }
        await settle(groupOf(unit));
    };

    const detach = (unit: Unit): void => {
        clearTimeout(unit.late);
        unit.room = undefined;
    };

    // A failure of one that has nobody left to harm: tried once more, then off.
    const failedAlone = (unit: Unit, why: string): void => {
        detach(unit);
        unit.restarts += 1;
        if (recent(unit.failedAt) >= timing.failuresAlone) {
            unit.off = { at: Date.now(), why };
            deps.log(`[${unit.wanted.unit.id}] is switched off: ${why}`);
            become(unit, "error", why);
            return;
        }
        deps.log(`[${unit.wanted.unit.id}] failed on its own and is started again: ${why}`);
        become(unit, "starting", why);
        retryLater(unit);
    };

    const retryLater = (unit: Unit): void => {
        clearTimeout(unit.retry);
        const ran = Date.now() - unit.since;
        unit.retry = setTimeout(() => {
            unit.retry = undefined;
            void settle(groupOf(unit));
        }, unit.ladder.next(ran));
    };

    // Ends a thread that no longer serves, now, and answers for who was on it.
    const endFaulty = (live: LiveRoom, culprit: string | undefined, why: string, faulty = true): void => {
        if (rooms.get(live.group) !== live) {
            return;
        }
        live.endedWhy = why;
        live.room.kill();
        lingering.add(live.room);
        replace(live, culprit, why, faulty);
    };

    const over = (live: LiveRoom, end: RoomEnd): void => {
        if (ended || rooms.get(live.group) !== live) {
            return;
        }
        if (!able) {
            deps.unable(end.detail);
            return;
        }
        const exited = live.exiting === undefined ? end.detail : `it called process.exit(${String(live.exiting.code)})`;
        const why = end.memory ? `it ran out of memory (it may use ${String(live.room.limitMb)} MB)` : exited;
        live.endedWhy = why;
        replace(live, live.exiting?.id ?? (end.memory ? mostHeld(live) : undefined) ?? live.watch?.named() ?? suspectOf(live), why, true);
    };

    // The thread is gone: its extensions start again, without the one it failed by. Not `faulty`, it was the machine's
    // doing, and they start again as they were.
    const replace = (live: LiveRoom, culprit: string | undefined, why: string, faulty: boolean): void => {
        rooms.delete(live.group);
        live.watch?.stop();
        live.culprit = culprit;
        const tenants = tenantsOf(live);
        for (const unit of tenants) {
            detach(unit);
            unit.restarts += 1;
            unit.state = "starting";
            unit.since = Date.now();
        }
        // After they all read as starting: a request cut here looks for its extension again at once.
        live.over.abort();
        if (faulty && !live.room.shared) {
            for (const unit of tenants) {
                unit.restarts -= 1;
                failedAlone(unit, why);
            }
            return;
        }
        const guilty = culprit === undefined ? undefined : units.get(culprit);
        if (guilty !== undefined && groupOf(guilty) === live.group) {
            guilty.restarts -= 1;
            void moveOut(guilty, why);
            return;
        }
        // Named, and already out: what it left behind in the shared thread did this, and is gone with it.
        if (faulty && guilty === undefined) {
            splitUnnamed(live.group, tenants, why);
        }
        changed();
        void settle(live.group);
    };

    // Nobody could be named. Once may be chance; when it happens again the thread's extensions go on two threads, so
    // each time halves who it can be, until one is alone with it.
    const splitUnnamed = (group: string, tenants: readonly Unit[], why: string): void => {
        deps.log(`the extensions' shared thread "${group}" ended and nothing names one: ${why}`);
        const sharing = tenants.filter((unit) => unit.home === "pool");
        if (recent(unnamedAt) < 2) {
            return;
        }
        if (sharing.length === 1) {
            for (const unit of sharing) {
                void moveOut(unit, why);
            }
            return;
        }
        splits += 1;
        const other = `${group.split("/")[0] ?? group}/${String(splits)}`;
        for (const unit of sharing.slice(0, Math.floor(sharing.length / 2))) {
            unit.pool = other;
        }
        void settle(other);
    };

    const hearStray = (live: LiveRoom, message: Extract<FromThread, { say: "stray" }>): void => {
        const unit = message.id === undefined ? undefined : units.get(message.id);
        deps.log(`[${message.id ?? live.group}] an error nobody caught: ${message.stack ?? message.message}`);
        if (unit?.room !== live) {
            return;
        }
        unit.strays = { count: (unit.strays?.count ?? 0) + 1, at: Date.now(), message: message.message };
        if (live.room.shared && recent(unit.strayAt) >= timing.strays) {
            void moveOut(unit, `${String(timing.strays)} errors nobody caught within ${seconds(timing.countedMs)}, the last: ${message.message}`);
            return;
        }
        changed();
    };

    const hear = (live: LiveRoom, message: FromThread): void => {
        switch (message.say) {
            case "ready":
                able = true;
                live.ready = true;
                live.task = message.task;
                changed();
                return;
            case "pong":
                live.watch?.pong();
                return;
            case "stopped":
                live.stopping.get(message.ids.join(" "))?.();
                return;
            case "holders":
                live.holders = message.holders;
                return;
            case "out":
                deps.out(message.id, message.text);
                return;
            case "stray":
                hearStray(live, message);
                return;
            case "exiting":
                live.exiting = { id: message.id, code: message.code };
                deps.log(`[${message.id ?? live.group}] called process.exit(${String(message.code)})`);
                if (live.room.shared) {
                    blame(live, message.id, "it called process.exit, which would have ended every extension");
                }
                return;
            case "native":
                deps.log(`[${message.id ?? live.group}] loads native code: ${message.file}`);
                blame(live, message.id, `it runs native code (${message.file.split("/").at(-1) ?? message.file}), which can end every extension at once`, "process");
                return;
            case "started":
            case "failed":
                hearStart(live, message);
        }
    };

    const blame = (live: LiveRoom, id: string | undefined, why: string, home?: Placement["home"]): void => {
        const unit = id === undefined ? undefined : units.get(id);
        if (unit?.room === live) {
            void moveOut(unit, why, home);
        }
    };

    const hearStart = (live: LiveRoom, message: Extract<FromThread, { say: "started" | "failed" }>): void => {
        live.progressAt = Date.now();
        const tenant = live.tenants.get(message.id);
        if (tenant !== undefined) {
            tenant.stoppable = message.say === "started" && message.stoppable;
        }
        const unit = units.get(message.id);
        // Moved or replaced while it was starting here.
        if (unit === undefined || unit.room !== live) {
            return;
        }
        clearTimeout(unit.late);
        if (message.say === "started") {
            become(unit, "running");
            return;
        }
        become(unit, "error", message.detail);
        if (unit.wanted.unit.kind === "process") {
            // A connection that could not start is tried again, as a process that exits is.
            detach(unit);
            live.tenants.delete(message.id);
            unit.restarts += 1;
            retryLater(unit);
        }
    };

    const placeOf = ({ outside, placed }: WantedUnit): Pick<Unit, "home" | "movedOut" | "off"> => ({
        home: placed?.home ?? (outside ? "thread" : "pool"),
        movedOut: placed?.movedOut,
        off: placed?.off,
    });

    // The threads a change has to reach: where it was, then where it goes.
    const take = (wanted: WantedUnit): { readonly from?: string; readonly to?: string } => {
        const { id, kind } = wanted.unit;
        const known = units.get(id);
        if (known !== undefined && known.wanted.key === wanted.key) {
            known.wanted = wanted;
            return {};
        }
        if (known === undefined) {
            const fresh: Unit = {
                wanted,
                pool: kind === "backend" ? BACKENDS : CONNECTIONS,
                ...placeOf(wanted),
                state: "starting",
                since: Date.now(),
                restarts: 0,
                strayAt: [],
                slowAt: [],
                failedAt: [],
                ladder: createBackoff({ floorMs: timing.retryMs, capMs: 60_000, stableMs: 60_000 }),
            };
            fresh.state = fresh.off === undefined ? "starting" : "error";
            fresh.detail = fresh.off?.why;
            units.set(id, fresh);
            return { to: groupOf(fresh) };
        }
        const before = groupOf(known);
        clearTimeout(known.retry);
        clearTimeout(known.late);
        // New code, or new settings for the same: what the daemon still holds against it says which.
        Object.assign(known, { wanted, retry: undefined, ...placeOf(wanted) });
        for (const times of [known.strayAt, known.slowAt, known.failedAt]) {
            times.length = 0;
        }
        known.strays = undefined;
        known.state = known.off === undefined ? "starting" : "error";
        known.detail = known.off?.why;
        known.since = Date.now();
        return { from: before, to: groupOf(known) };
    };

    return {
        able: () => able,
        apply: async (wanted) => {
            const emptied = new Set<string>();
            const filled = new Set<string>();
            const ids = new Set(wanted.map(({ unit }) => unit.id));
            for (const [id, unit] of units) {
                if (!ids.has(id)) {
                    clearTimeout(unit.retry);
                    clearTimeout(unit.late);
                    units.delete(id);
                    emptied.add(groupOf(unit));
                }
            }
            for (const { from, to } of wanted.map(take)) {
                if (from !== undefined) {
                    emptied.add(from);
                }
                if (to !== undefined) {
                    filled.add(to);
                }
            }
            changed();
            // An old copy ends before its new one starts elsewhere.
            await Promise.all([...emptied].map(settle));
            await Promise.all([...filled].filter((group) => !emptied.has(group)).map(settle));
        },
        statuses: () =>
            [...units.values()].map((unit) => ({
                id: unit.wanted.unit.id,
                kind: unit.wanted.unit.kind,
                state: unit.state,
                ...opt("detail", unit.detail),
                runsIn: unit.home,
                ...opt("movedOut", unit.movedOut),
                ...opt("off", unit.off),
                restarts: unit.restarts,
                since: unit.since,
                ...opt("strays", unit.strays),
            })),
        where: (id) => {
            const unit = units.get(id);
            if (unit === undefined) {
                return { at: "refused", status: 404, why: `no backend for extension "${id}"` };
            }
            if (unit.off !== undefined) {
                return { at: "refused", status: 503, why: `the "${id}" backend is switched off: ${unit.off.why}` };
            }
            const live = unit.room;
            if (unit.state === "starting" || live === undefined || !live.ready || live.watch?.silent() === true) {
                return { at: "wait" };
            }
            return { at: "room", room: live };
        },
        moved: () => wake.promise,
        startAgain: (id) => {
            const unit = units.get(id);
            if (unit?.off === undefined) {
                return false;
            }
            unit.off = undefined;
            unit.failedAt.length = 0;
            become(unit, "starting");
            void settle(groupOf(unit));
            return true;
        },
        rooms: () => [...rooms.values()],
        lingers: () => [...lingering].some((room) => !room.gone()),
        end: async () => {
            ended = true;
            for (const unit of units.values()) {
                clearTimeout(unit.retry);
                clearTimeout(unit.late);
            }
            await Promise.all([...rooms.values()].map(closeRoom));
        },
    };
};

const kindOf = (tenants: readonly Unit[]): Room["kind"] => (tenants.some((unit) => unit.home === "process") ? "process" : "thread");

const seconds = (ms: number): string => {
    if (ms < 1_000) {
        return `${String(Math.round(ms))} ms`;
    }
    const whole = Math.round(ms / 1_000);
    return whole >= 120 ? `${String(Math.round(whole / 60))} minutes` : `${whole === 1 ? "1 second" : `${String(whole)} seconds`}`;
};
