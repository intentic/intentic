import {
    COST_BYTES,
    costBytesOf,
    countedBytesOf,
    freeBytesOf,
    judge,
    type MemoryReading,
    PERSON_RESERVE_BYTES,
    type RoomWorkload,
    RESERVATION_MS,
    type RoomJudgement,
    type RoomSize,
    type ShortMemory,
    STALL_PERCENT,
    STALL_SUSTAINED_PERCENT,
} from "@intentic/constants/memory-room";
import { type Activity, activityCell, anyActive, whileActive } from "../seams/gates/activity.js";
import { type AgentRoom, type Lease, type LeaseSource, agentRoomOf, leasedTurn, leaseFor, leaseWords, ON_TIME_LEASE_GRACE_MS, steadyHostOf } from "./leases/agent-leases.js";
import { othersGrowthOf } from "./readings/others-growth.js";
import { createReadings, readMemoryReading, type ReadReading, RECENT_MS, REUSE_MS } from "./readings/room-readings.js";
import { createHolds, heldOff, holdFor, type HoldLedger, type Holds, type Lane, runningWork, type ShortEnding, type Taken } from "./room-wait-queue.js";
import type { WorkloadClass } from "./workload-class.js";

// The one place this daemon decides whether there is room for more work. One sampler reads the sandbox's memory by the
// formula in @intentic/constants/memory-room (limit memory.high → memory.max → the machine, and never above the workload
// leaf's wall plus what runs outside the leaf, since everything admitted runs in it; used = working set + swap,
// counted against the limit by its resident part until swap is full; stall = PSI full over ten seconds and a minute), and every consumer reads that one snapshot: the turn door, a child waiting for room, the
// heavy-command queue through the room socket (room-socket.ts), the editor's gauge (live-metrics.ts), and a child's
// death certificate (child-death.ts). What admitted work holds before the reading shows it is kept in one ledger, keyed
// by where the work runs, so work sent to a runner holds nothing here.

// The cost of each class is the formula module's table; this line is where the daemon checks it covers every class.
export const WORKLOAD_COST_BYTES: Readonly<Record<WorkloadClass, number>> = COST_BYTES;

const SAMPLE_MS = 10_000;
/* THE SAMPLER RUNS WHILE A RUN OF READINGS IS READ (2026-12-07). What reads the run rather than one reading taken on
   demand: how long memory has stayed free before a conversation held for memory is let go (`roomSince`), whether memory
   ran short in the minutes before a runtime died (`shortRecently`, a turn's), the host's last minute for an agent turn
   nobody waits on (agent-leases.ts steadyHostOf, while turns run), and work held for room, which each reading looks for.
   Every other reader (the turn door, the room socket, the editor's gauge, the minute series) takes a reading when it asks.
   So once `follow` hands it an activity (bootstrap/activity/daemon-activity.ts: work running, an editor connected, or
   a conversation held for memory), it samples only while that holds or work is held here, from a reading at once; the
   minute series' own reading (resource-metrics.ts) keeps the last minute from ever being empty. */
// Held work is woken by `changed` (something let memory go) and by each sampler reading; this interval is only the floor
// under those, for a release no event reports (2026-10-20).
const WAIT_INTERVAL_MS = 5_000;
// While work is held, how often the processes named by reservations are checked, so a holder that died frees its room
// within about a second rather than at its next look (2026-10-20).
const HOLDER_CHECK_MS = 1_000;
// How long work nobody is waiting on is held for room before it is turned away.
export const WAIT_DEADLINE_MS = 10 * 60_000;

/* THE DISK HOLDS WORK FOR A MINUTE AND A HALF, NOT FOR AS LONG AS IT IS BUSY (2026-12-25, the overnight audit). The formula
   holds work nobody waits on that moves much of the disk (memory-room.mjs `movesDisk`; every kind, until 2026-12-26) while
   it is saturated. With twenty agents at once it was, in 29% of a day's minutes and up to 26 of them running, and none of
   that was memory: a median 16.8 GiB was free meanwhile. Half of what the disk held was let go within 48 s for a command
   and 112 s for an agent turn; the longest waited 18 and 48 minutes, and 21 of the 32 hours it held work came after the
   first minute and a half. A burst passes in that time; a disk busy for longer is these agents' own work, which one more
   start slows and no wait ends. So past this, from the first look that the disk alone held it, a request is judged on
   memory and the host as always, and on the disk no more. */
export const DISK_HOLD_MS = 90_000;
// How long a request the disk held may go unasked before its next ask is a new one.
const DISK_HOLD_FORGOTTEN_MS = 5 * 60_000;

// How long the disk has held each request, over every ask made for it: a heavy command asks a minute at a time, by its
// process, and an agent turn again after each deadline, by its conversation.
const diskPatience = (): { readonly over: (request: AdmitRequest, at: number) => boolean; readonly done: (request: AdmitRequest) => void } => {
    const held = new Map<unknown, { readonly since: number; seen: number }>();
    const keyOf = (request: AdmitRequest): unknown => request.pid ?? (request.owner === undefined ? request : `${request.workload} ${request.owner}`);
    return {
        over: (request, at) => {
            for (const [key, entry] of held) {
                if (at - entry.seen > DISK_HOLD_FORGOTTEN_MS) {
                    held.delete(key);
                }
            }
            const key = keyOf(request);
            const entry = held.get(key) ?? { since: at, seen: at };
            entry.seen = at;
            held.set(key, entry);
            return at - entry.since >= DISK_HOLD_MS;
        },
        done: (request) => {
            held.delete(keyOf(request));
        },
    };
};

// The verdict, and for an agent turn with leases, the sandbox's own room judged with them held, named as theirs where
// they are what holds it. Never the host's: what agents here grow into is first the cache their VM already holds (WSL,
// Docker Desktop), which the host's figure does not count as its own, and held to it the host's floor would stop them.
const verdictOf = (request: AdmitRequest, reading: MemoryReading, reservedBytes: number, lease?: Lease): RoomJudgement => {
    const asked = {
        workload: request.workload,
        attended: request.attended,
        size: request.size,
        costBytes: lease?.costBytes,
        reserve: request.reserve,
        reservedBytes,
        movesDisk: request.movesDisk ?? request.workload === "install",
    };
    const judged = judge(reading, asked);
    if (judged.verdict !== "run" || lease === undefined || lease.heldBytes === 0) {
        return judged;
    }
    const leased = judge({ ...reading, host: undefined }, { ...asked, reservedBytes: reservedBytes + lease.heldBytes });
    return leased.verdict === "run" ? judged : { ...leased, diagnosis: leaseWords(lease, leased, request.reserve ?? !request.attended) };
};

// Where admitted work runs: this sandbox, or a runner by id, which holds nothing here.
export type WorkPlace = "local" | { readonly runner: string };

export interface BudgetSnapshot {
    // Epoch milliseconds.
    readonly at: number;
    readonly reading: MemoryReading;
    // What admitted work on this sandbox still holds off the reading.
    readonly reservedBytes: number;
    // limit − used (never more than the machine has available) − reserved; undefined where nothing measures it.
    readonly freeBytes: number | undefined;
    // What a person's turn needs free, and the stalls (ten seconds, a minute) past which nothing is admitted unasked:
    // the gauge warns on these.
    readonly personNeedBytes: number;
    readonly stallLimitPercent: number;
    readonly stallSustainedLimitPercent: number;
    // The agent turns holding leases and how many more fit now (agent-leases.ts); absent until leases are handed over.
    readonly agents?: AgentRoom;
}

export interface AdmitRequest {
    readonly workload: WorkloadClass;
    // A person is waiting on it: short memory then warns them (once a spell) instead of holding it.
    readonly attended: boolean;
    // The conversation it is for; its own reservation never counts against it.
    readonly owner?: string | undefined;
    // Who is asking, for the once-a-spell warning; "" when the daemon cannot name them.
    readonly actor?: string | undefined;
    readonly where?: WorkPlace;
    // A toolchain command priced by its named shape (SIZE_BYTES in @intentic/constants/memory-room) instead of its class.
    readonly size?: RoomSize | undefined;
    // The process the admitted work runs as: its reservation is handed back the moment it exits, rather than held for
    // RESERVATION_MS by a one-second test that has long finished (measured: 5 GiB held that way on a quiet sandbox).
    readonly pid?: number | undefined;
    // The pool it takes a slot in once admitted, and how many of that pool run at once (bin/queue-run). While as many of
    // its pool were admitted before it and still run, it only waits for its slot: its reservation starts once one is free.
    readonly lane?: Lane | undefined;
    // Whether it moves enough of the disk to wait while that is saturated (memory-room.mjs `movesDisk`); by default only
    // an install does.
    readonly movesDisk?: boolean | undefined;
    // The processes it runs under, nearest first: admitted work among them is never what it waits on, since it cannot end
    // before this work does (a `pnpm -r typecheck` whose `vue-tsc` queues for room again).
    readonly under?: readonly number[] | undefined;
    // Whether it leaves a person's turn (PERSON_RESERVE_BYTES) free beside its own cost; by default, unless attended. False
    // for a child of a turn a person is watching (child-room.ts): it is held, never refused, but serves that person already.
    readonly reserve?: boolean | undefined;
    // Hold work nobody is waiting on until there is room, instead of answering `wait`.
    readonly wait?: {
        readonly deadlineMs?: number;
        readonly intervalMs?: number;
        readonly signal?: AbortSignal | undefined;
        // Told once, on the first short reading, with what is short and the verdict's figures (free, needed).
        readonly onShort?: (diagnosis: string, judged: RoomJudgement) => void;
        // Give the wait up before its deadline once waiting cannot help (memory-room.mjs `stuckWait`): for a caller that
        // decides what its work does when the wait ends short (the room socket's heavy commands), not one that would not start.
        readonly giveUpWhenStuck?: boolean;
        // Asked once the hold ends short of room: whether the caller starts its work anyway, with what there is. True holds
        // the work's price in the ledger as an admission would (and its process counts as running admitted work), so the
        // next request, or several ending at once, does not start into the same room (2026-12-08, the shinobi-society
        // sandbox: commands started "anyway" held nothing, and the ones after them were admitted on top).
        readonly startsShort?: (ending: ShortEnding) => boolean;
    };
    // The door will be asked again for this owner (a child admitted before its turn is started): the admission is kept
    // for it, and the door's own admission takes it instead of judging a second time.
    readonly forTurn?: boolean;
    // Whose fan-out it is part of (a child's parent): held work of different groups takes turns for room, so one parent's
    // wide fan-out cannot keep another's first child waiting behind all of its own (room-wait-queue.ts fairOrder).
    readonly group?: string | undefined;
    // An agent turn due at a moment (an automation's fire, epoch ms): other agent turns' leases hold it only for
    // ON_TIME_LEASE_GRACE_MS past it, then it is judged on the room memory measures (agent-leases.ts).
    readonly dueAt?: number | undefined;
}

export type Admission =
    | { readonly verdict: "run"; readonly waitedMs: number }
    | { readonly verdict: "wait"; readonly message: string; readonly waitedMs: number }
    | {
          readonly verdict: "refuse";
          readonly message: string;
          readonly memory?: ShortMemory;
          readonly waitedMs: number;
          // Held work only: what was still short when its hold ended, without the sentence around it, whether waiting had
          // stopped helping by then (memory-room.mjs `stuckWait`), and whether its caller starts it anyway, its price held
          // for it (`startsShort`).
          readonly diagnosis?: string;
          readonly stuck?: boolean;
          readonly startedShort?: boolean;
      };

export { heldOff } from "./room-wait-queue.js";
export type { ShortEnding } from "./room-wait-queue.js";

export interface ResourceBudget {
    // The shared reading, no older than `maxAgeMs` (a second by default); 0 for a reading taken now.
    readonly snapshot: (maxAgeMs?: number) => Promise<BudgetSnapshot>;
    // The only verdict: run, wait (nobody waiting on it, no `wait` asked) or refuse. Never admits and then refuses the
    // same request: an admission a later door would judge again is kept for it (`forTurn`).
    readonly admit: (request: AdmitRequest) => Promise<Admission>;
    // Whether any reading in the last few minutes had no room for work nobody waits on: why a runtime died, read off
    // what the sampler already saw rather than a verdict taken now. The sandbox's own room only: a death in here is not
    // the host machine's to explain.
    readonly shortRecently: (windowMs?: number) => Promise<boolean>;
    // Since when (ms) every reading has had room for a person's turn, unbroken up to one taken now; undefined while that
    // one has none. How long memory has stayed free, which a hold waiting for room reads before it lets anything go
    // (turn-resume.ts, releaseRoomHolds): one good sample between two short ones is not memory calming down.
    readonly roomSince: () => Promise<number | undefined>;
    // Something that held memory let it go (a turn settled, a job or child ended): held work looks again now rather than
    // at its next interval. Cheap when nothing is held.
    readonly changed: () => void;
    // From now on the sampler runs only while `activity` holds or work is held for room; until then, always.
    readonly follow: (activity: Activity) => void;
    // The agent turn admitted for this owner ended, or never began: what its admission still reserves is handed back at
    // once, and held work looks again. A turn refused or cancelled before its runtime ran never shows in a reading or a
    // lease, so its reservation held RESERVATION_MS of room nothing used (2026-12-01, ADEMark C1: four children refused
    // at their start held 3 GiB, and their four retries waited for memory behind them).
    readonly release: (owner: string) => void;
    readonly stop: () => void;
}

// What a person deciding whether to go ahead is risking; the sentence states the stakes and leaves the choice to them.
const STAKES = "Starting another agent now can slow the running ones down, and if memory runs out, the system kills processes to free it.";

interface Reservation {
    readonly owner: string | undefined;
    // An agent turn's reservation stands only until its lease does (`localHeld`).
    readonly workload: RoomWorkload;
    readonly place: WorkPlace;
    readonly bytes: number;
    // When it was admitted; for work still waiting for a slot of its `lane`, the last look at it (`localHeld`).
    at: number;
    readonly pid: number | undefined;
    readonly lane: Lane | undefined;
    // What counted against the limit in the reading it was admitted on: how far the reading has grown since is the work
    // it was for showing up, which it stops holding (`localHeld`). Undefined where no reading measured it.
    countedAt: number | undefined;
    // Kept for the door's own admission of the same owner, which takes it instead of judging.
    ticket: boolean;
}

// An agent turn's reservation is done once its lease stands for it: the scan has seen the turn, so the reading shows what
// it holds and the lease what it may still grow into. Gone for good, so a turn that ends inside RESERVATION_MS does not
// bring it back once its lease is.
const supersede = (reservations: Map<string, Reservation>, leased: ReadonlySet<string> | undefined): void => {
    for (const [id, held] of reservations) {
        if (held.workload === "agentRuntime" && held.owner !== undefined && leased?.has(held.owner) === true) {
            reservations.delete(id);
        }
    }
};

// Drops what an owner's agent turns still reserve: the turn ended, or never began (ResourceBudget.release). Whether any was held.
const dropTurnOf = (reservations: Map<string, Reservation>, owner: string): boolean => {
    let dropped = false;
    for (const [id, held] of reservations) {
        if (held.owner === owner && held.workload === "agentRuntime") {
            dropped = reservations.delete(id);
        }
    }
    return dropped;
};

// Whether any reading since `from` had no room for work nobody waits on, by the sandbox's own room alone.
const shortSince = (recent: readonly Taken[], from: number): boolean =>
    recent.some((taken) => taken.at >= from && judge({ ...taken.reading, host: undefined }, { workload: "agentRuntime", attended: false, reservedBytes: 0 }).verdict !== "run");

// The snapshot of one reading with what admitted work still holds off it.
const snapshotFrom = (taken: Taken, reservedBytes: number): BudgetSnapshot => {
    const free = freeBytesOf(taken.reading);
    return {
        at: taken.at,
        reading: taken.reading,
        reservedBytes,
        freeBytes: free === undefined ? undefined : Math.max(0, free - reservedBytes),
        personNeedBytes: PERSON_RESERVE_BYTES,
        stallLimitPercent: STALL_PERCENT,
        stallSustainedLimitPercent: STALL_SUSTAINED_PERCENT,
    };
};

// Whether a process is still running here; one this daemon may not signal still counts as running.
const processAlive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error instanceof Error && "code" in error && error.code === "EPERM";
    }
};

// One sample: a reading, which is also a look for held work so room it sees is taken at once.
const sampleOnce = (reading: () => Promise<Taken>, holds: Pick<Holds, "look">): void =>
    void reading()
        .then(() => holds.look(false))
        // the files are read with their own failures absorbed; a sample that still fails takes the next
        .catch(() => undefined);

// The sampler: a sample every `sampleMs` until the answered stop.
const startSampler = (sampleMs: number, sample: () => void): (() => void) => {
    // allow(product-polling): memory and PSI readings have no push, and the room judges a run of readings (roomSince); only while work runs, an editor is connected, or work or a conversation waits for room.
    const timer = setInterval(sample, sampleMs);
    timer.unref();
    return () => clearInterval(timer);
};

interface Sampling {
    // Work is held for room here (room-wait-queue.ts onHeld), or no longer.
    readonly held: (held: boolean) => void;
    readonly follow: ResourceBudget["follow"];
    readonly stop: () => void;
}

// What runs the sampler: always, until `follow` hands it an activity; then while that holds or work is held here, from a
// sample at once. A `sampleMs` of 0 never samples on a timer.
const samplingOf = (sampleMs: number, sample: () => void): Sampling => {
    const queued = activityCell();
    if (sampleMs <= 0) {
        return { held: queued.set, follow: () => undefined, stop: () => undefined };
    }
    let stop = startSampler(sampleMs, sample);
    return {
        held: queued.set,
        follow: (activity) => {
            stop();
            stop = whileActive(anyActive(activity, queued), () => {
                sample();
                return startSampler(sampleMs, sample);
            });
        },
        stop: () => stop(),
    };
};

// Since when every reading had room by `hasRoom`, from `taken` back through `recent` until one had none; undefined while
// `taken` itself has none.
const roomRunSince = (taken: Taken, recent: readonly Taken[], hasRoom: (reading: Taken) => boolean): number | undefined => {
    if (!hasRoom(taken)) {
        return undefined;
    }
    let since = taken.at;
    for (let index = recent.length - 1; index >= 0; index -= 1) {
        const earlier = recent[index];
        if (earlier === undefined || !hasRoom(earlier)) {
            break;
        }
        since = Math.min(since, earlier.at);
    }
    return since;
};

export const createResourceBudget = ({
    read = () => readMemoryReading(),
    now = Date.now,
    alive = processAlive,
    sampleMs = SAMPLE_MS,
    leases = () => undefined,
    waitIntervalMs = WAIT_INTERVAL_MS,
    waitDeadlineMs = WAIT_DEADLINE_MS,
    holderCheckMs = HOLDER_CHECK_MS,
}: {
    // The sandbox's reading; `hostAwareReading` adds the machine it runs on.
    readonly read?: ReadReading;
    readonly now?: () => number;
    // Whether the process an admission named is still running.
    readonly alive?: (pid: number) => boolean;
    // 0 takes no timed samples: readings are taken only when asked for.
    readonly sampleMs?: number;
    // The agent turns running here and their envelope (`leaseSlot`); none, and agent turns are judged as before leases.
    readonly leases?: LeaseSource;
    // How often held work looks again, and how long it is held before it is turned away, unless a request says.
    readonly waitIntervalMs?: number;
    readonly waitDeadlineMs?: number;
    // How often, while work is held, the processes reservations name are checked; 0 never checks on a timer.
    readonly holderCheckMs?: number;
} = {}): ResourceBudget => {
    const reservations = new Map<string, Reservation>();
    const running = runningWork(alive);
    const disk = diskPatience();
    let nextId = 0;
    const { recent, take: reading } = createReadings(read, now);
    // Who has been warned this spell; a spell ends at the first reading with room for a person's turn.
    const warned = new Set<string>();

    const slotless = (held: Reservation): boolean => held.pid !== undefined && held.lane !== undefined && running.behind(held.pid, held.lane);
    const live = (at: number): Reservation[] => {
        for (const [id, held] of reservations) {
            if ((at - held.at >= RESERVATION_MS && !slotless(held)) || (held.pid !== undefined && !alive(held.pid))) {
                reservations.delete(id);
            }
        }
        return [...reservations.values()];
    };
    /* WORK ADMITTED AHEAD OF ITS SLOT HOLDS NOTHING YET (2026-12-26). queue-run asks for memory first and for a slot of its
       pool after, so on the evening the sandbox ran out seven `lsp diag` runs were admitted to a pool of two: five held
       room for ninety seconds that nothing used, while other work waited for it (waits that began behind reserved room
       began behind a mean 7.5 GiB of it), and then started with none held. As many of a pool as run at once hold their
       price; one behind them does from when it is among them, on the reading of that moment. */
    const localHeld = (taken: Taken, except?: string): number => {
        const counted = countedBytesOf(taken.reading);
        const holding = live(taken.at).filter((held) => {
            if (held.place !== "local" || (except !== undefined && held.owner === except)) {
                return false;
            }
            if (!slotless(held)) {
                return true;
            }
            held.at = taken.at;
            held.countedAt = counted;
            return false;
        });
        return heldOff(holding, counted);
    };

    const snapshotOf = (taken: { readonly at: number; readonly reading: MemoryReading }): BudgetSnapshot => {
        const held = leases();
        supersede(reservations, held === undefined ? undefined : new Set(held.agents.keys()));
        const snapshot = snapshotFrom(taken, localHeld(taken));
        const agents = agentRoomOf(held, freeBytesOf(taken.reading), snapshot.reservedBytes);
        return agents === undefined ? snapshot : { ...snapshot, agents };
    };

    // `taken` is the reading the admission was judged on, or only its time where none was (work sent to a runner);
    // `costBytes` what it was priced at where that is not its class's price (an agent turn's envelope).
    const claim = (request: AdmitRequest, taken: Taken | { readonly at: number; readonly reading?: undefined }, costBytes?: number): void => {
        const { at } = taken;
        nextId += 1;
        // A pid this daemon cannot see (another pid namespace) would read as exited at once: the timed hold stands.
        const pid = request.pid !== undefined && alive(request.pid) ? request.pid : undefined;
        const place = request.where ?? "local";
        reservations.set(String(nextId), {
            owner: request.owner,
            workload: request.workload,
            place,
            bytes: costBytes ?? (request.size === undefined ? WORKLOAD_COST_BYTES[request.workload] : costBytesOf(request.workload, request.size)),
            at,
            pid,
            lane: request.lane,
            countedAt: taken.reading === undefined ? undefined : countedBytesOf(taken.reading),
            ticket: request.forTurn === true && request.owner !== undefined,
        });
        if (pid !== undefined && place === "local") {
            running.add(pid, request.lane);
        }
    };

    // A kept admission for this owner, taken once: the door's answer for a child admitted before its turn began.
    const redeem = (owner: string | undefined, at: number): boolean => {
        const kept = owner === undefined ? undefined : live(at).find((held) => held.owner === owner && held.ticket);
        if (kept === undefined) {
            return false;
        }
        kept.ticket = false;
        return true;
    };

    // One verdict on one reading, with no await between it and the claim, so the next request's verdict counts this one.
    const decide = (request: AdmitRequest, taken: { readonly at: number; readonly reading: MemoryReading }): RoomJudgement => {
        const lease = leaseFor(request, leases());
        supersede(reservations, lease?.owners);
        const seen = leasedTurn(request) ? steadyHostOf(taken, recent) : taken.reading;
        // A person's work is judged on what there is; the rest also on what others on this machine are taking of it.
        const judgedOn = request.attended ? seen : { ...seen, othersTookBytes: othersGrowthOf(taken, recent) };
        // A turn due at a moment, past its grace: priced at its envelope, but the other turns' leases no longer hold it.
        const overdue = lease !== undefined && request.dueAt !== undefined && taken.at >= request.dueAt + ON_TIME_LEASE_GRACE_MS;
        const held = overdue ? { ...lease, heldBytes: 0 } : lease;
        const reserved = localHeld(taken, request.owner);
        let judged = verdictOf(request, judgedOn, reserved, held);
        if (judged.disk === true && disk.over(request, taken.at)) {
            judged = verdictOf(request, { ...judgedOn, ioStallPercent: 0, ioStallSustainedPercent: 0 }, reserved, held);
        }
        if (judged.verdict === "run") {
            disk.done(request);
            claim(request, taken, lease?.costBytes);
        }
        return judged;
    };

    const sampling = samplingOf(sampleMs, () => sampleOnce(() => reading(), holds));
    const holds = createHolds({
        take: (fresh, forHost) => reading(fresh ? 0 : REUSE_MS, forHost),
        decide,
        dropGone: () => {
            const before = reservations.size;
            live(now());
            return reservations.size < before;
        },
        holderCheckMs,
        onHeld: sampling.held,
    });

    const personHasRoom = (taken: { readonly at: number; readonly reading: MemoryReading }, reservedBytes = localHeld(taken)): boolean =>
        judge(taken.reading, { workload: "agentRuntime", attended: true, reservedBytes }).verdict === "run";

    // What held work reads of the ledger: the admitted work still running besides it and what it runs under, its verdict on
    // the newest reading and every claim made by now, and the claim of a short start, with no await between the two.
    const ledgerFor = (request: AdmitRequest, taken: Taken): HoldLedger => ({
        running: () => running.count([request.pid, ...(request.under ?? [])]),
        again: () => decide(request, recent.at(-1) ?? taken),
        claimShort: () => claim(request, { at: now(), reading: (recent.at(-1) ?? taken).reading }),
    });

    // The first verdict on a request, and the reading it was reached on. One that would hold work on the host's last
    // heartbeat is taken again on what the host says now (readings/room-readings.ts HOST_HELD_MAX_AGE_MS), after the work
    // already waiting, which that reading is theirs to judge first.
    const judgeFirst = async (request: AdmitRequest): Promise<{ readonly taken: Taken; readonly judged: RoomJudgement }> => {
        const taken = await reading();
        if (personHasRoom(taken)) {
            warned.clear();
        }
        const judged = decide(request, taken);
        if (judged.verdict !== "wait" || judged.host !== true) {
            return { taken, judged };
        }
        const asked = await reading(REUSE_MS, true);
        if (request.wait !== undefined) {
            await holds.settle();
        }
        return { taken: asked, judged: decide(request, asked) };
    };

    const admit = async (request: AdmitRequest): Promise<Admission> => {
        const startedAt = now();
        // Work that runs on a runner takes nothing from this sandbox, so this sandbox has no say in it.
        if (request.where !== undefined && request.where !== "local") {
            claim(request, { at: startedAt });
            return { verdict: "run", waitedMs: 0 };
        }
        if (redeem(request.owner, startedAt)) {
            return { verdict: "run", waitedMs: 0 };
        }
        // Work willing to wait lets work already waiting judge this reading first, rather than going past it (2026-10-20).
        if (request.wait !== undefined) {
            await holds.settle();
        }
        const { taken, judged } = await judgeFirst(request);
        if (judged.verdict === "run") {
            return { verdict: "run", waitedMs: 0 };
        }
        const diagnosis = judged.diagnosis ?? "Sandbox memory is low";
        if (judged.verdict === "refuse") {
            // Keyed by person: one member's choice to go ahead does not answer for another who has not been told.
            const who = request.actor ?? "";
            if (warned.has(who)) {
                claim(request, taken);
                return { verdict: "run", waitedMs: 0 };
            }
            warned.add(who);
            return { verdict: "refuse", message: `${diagnosis}. ${STAKES}`, ...(judged.memory === undefined ? {} : { memory: judged.memory }), waitedMs: 0 };
        }
        if (request.wait === undefined) {
            return { verdict: "wait", message: diagnosis, waitedMs: 0 };
        }
        return holdFor(holds, request, { judged, diagnosis }, { startedAt, now, deadlineMs: waitDeadlineMs, intervalMs: waitIntervalMs, ...ledgerFor(request, taken) });
    };

    return {
        snapshot: async (maxAgeMs) => snapshotOf(await reading(maxAgeMs)),
        admit,
        shortRecently: async (windowMs = RECENT_MS) => shortSince(recent, (await reading(0)).at - windowMs),
        // Every reading is judged against what admitted work holds now, so work let go a moment ago counts against the
        // whole run of readings rather than only the newest.
        roomSince: async () => {
            const taken = await reading();
            const reserved = localHeld(taken);
            return roomRunSince(taken, recent, (earlier) => personHasRoom(earlier, reserved));
        },
        changed: () => holds.look(true),
        follow: sampling.follow,
        release: (owner) => {
            if (dropTurnOf(reservations, owner)) {
                holds.look(true);
            }
        },
        stop: () => {
            sampling.stop();
            holds.stop();
        },
    };
};
