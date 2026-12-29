import { processIdentity, sameProcess } from "@intentic/base/proc-stat";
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
import { opt } from "../opt.js";
import { type Activity, activityCell, anyActive, whileActive } from "../seams/gates/activity.js";
import { type AgentRoom, type Lease, type LeaseSource, agentRoomOf, leasedTurn, leaseFor, leaseWords, ON_TIME_LEASE_GRACE_MS, steadyHostOf } from "./leases/agent-leases.js";
import type { RoomClaim } from "@intentic/sandbox-contract/schemas/room-ledger";
import { othersGrowthOf } from "./readings/others-growth.js";
import { createRoomLedger, type LedgerDoor, type Neighbours, type OwnShare, type PoolOf, type RoomLedger } from "./readings/room-ledger.js";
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

/* WHAT THE OTHER SANDBOXES ON THIS MEMORY POOL HOLD (2026-12-26, readings/room-ledger.ts). The computer's daemon keeps a
   ledger of what every sandbox's gate on one memory pool holds for work it admitted, and each look reads the last answer
   without waiting: what the others hold is not free here. It and what others took lately (others-growth.ts) are two
   guesses at the same neighbours' next growth, so the larger of the two is kept free, never both.
   Work a person is waiting on goes first: it counts what the others already hold, but not what work a person waits on
   over there is short of, which work nobody waits on here keeps free for them (and the computer's daemon counts each
   such wait for two minutes at most, so nothing waits behind it for ever). And where room on the pool is tight, a claim
   for work nobody waits on is judged by the computer's daemon before the work starts, one claim at a time there; with
   plenty of room it is only told, after. Plenty is room for one more of the largest commands per sandbox claiming
   there, after this one: two gates starting such work in the same instant both fit. */
const FAST_ROOM_BYTES = 8 * 1024 ** 3;
// How old a ledger answer work held for room is judged on at each look (readings/room-ledger.ts `renewed`).
const HELD_LEDGER_MS = 1_000;
// A person's work short of room here is kept free by the others this long after it was told, unless it is held here longer.
const PERSON_WAIT_MS = 60_000;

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
    // What the other sandboxes on this memory pool hold, by the last answer of the computer's daemon (readings/room-ledger.ts);
    // absent while no ledger answers. The gate's own words never name it, so the resource series is where it shows.
    readonly neighbours?: Neighbours;
}

export interface AdmitRequest {
    readonly workload: WorkloadClass;
    // A person is waiting on it: short memory then warns them (once a spell) instead of holding it.
    readonly attended: boolean;
    // The conversation it is for; its own reservation never counts against it.
    readonly owner?: string | undefined;
    // Who is asking, for the once-a-spell warning; "" when the daemon cannot name them.
    readonly actor?: string | undefined;
    // An attended request its person was already told is short of memory, and pressed to start all the same, or one let in
    // before its workspace was set up: admitted whatever is short, its price held. The warning alone cannot say so, since it
    // is forgotten at the first reading with room: memory that comes and goes had one between a refusal and its press, and
    // the press was refused as a first ask (2026-12-27).
    readonly goAhead?: boolean;
    readonly where?: WorkPlace;
    // A toolchain command priced by its named shape (SIZE_BYTES in @intentic/constants/memory-room) instead of its class.
    readonly size?: RoomSize | undefined;
    // The process the admitted work runs as: its reservation is handed back the moment it exits, rather than held for
    // RESERVATION_MS by a one-second test that has long finished (measured: 5 GiB held that way on a quiet sandbox).
    readonly pid?: number | undefined;
    readonly startTicks?: number | undefined;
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
    // The door will be asked again for this owner (a child admitted before its turn is started, a turn before its workspace
    // is set up): the admission is kept for it, and the door's own admission takes it instead of judging a second time.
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
          // Held work only: what was still short when its hold ended, without the sentence around it, and whether waiting had
          // stopped helping by then (memory-room.mjs `stuckWait`).
          readonly diagnosis?: string;
          readonly stuck?: boolean;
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
    // Admitted here, and being judged by the computer's daemon (readings/room-ledger.ts): counted here, not told there.
    pending: boolean;
    // An agent turn's reservation stands only until its lease does (`localHeld`).
    readonly workload: RoomWorkload;
    readonly place: WorkPlace;
    readonly bytes: number;
    // When it was admitted; for work still waiting for a slot of its `lane`, the last look at it (`localHeld`).
    at: number;
    readonly pid: number | undefined;
    readonly startTicks: number | undefined;
    readonly lane: Lane | undefined;
    // What counted against the limit in the reading it was admitted on: how far the reading has grown since is the work
    // it was for showing up, which it stops holding (`localHeld`). Undefined where no reading measured it.
    countedAt: number | undefined;
    // Kept for the door's own admission of the same owner, which takes it instead of judging.
    ticket: boolean;
}

// An agent turn's reservation is done once its lease stands for it: the scan has seen the turn, so the reading shows what
// it holds and the lease what it may still grow into. Gone for good, so a turn that ends inside RESERVATION_MS does not
// bring it back once its lease is. `gone` lets each go.
const supersede = (reservations: Map<string, Reservation>, leased: ReadonlySet<string> | undefined, gone: (id: string) => void): void => {
    for (const [id, held] of reservations) {
        if (held.workload === "agentRuntime" && held.owner !== undefined && leased?.has(held.owner) === true) {
            gone(id);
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

// Work a person is waiting on, by the gate's own lanes: a person's turn, or a child of a turn a person is watching.
const forPerson = (request: AdmitRequest): boolean => request.attended || request.reserve === false;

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
const processAlive = (pid: number, start?: number): boolean =>
    start === undefined ? processIdentity(pid) !== undefined : sameProcess({ pid, startTimeTicks: start });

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
    pool,
}: {
    // The sandbox's reading; `hostAwareReading` adds the machine it runs on.
    readonly read?: ReadReading;
    readonly now?: () => number;
    // Whether the process an admission named is still running.
    readonly alive?: (pid: number, start?: number) => boolean;
    // 0 takes no timed samples: readings are taken only when asked for.
    readonly sampleMs?: number;
    // The agent turns running here and their envelope (`leaseSlot`); none, and agent turns are judged as before leases.
    readonly leases?: LeaseSource;
    // How often held work looks again, and how long it is held before it is turned away, unless a request says.
    readonly waitIntervalMs?: number;
    readonly waitDeadlineMs?: number;
    // How often, while work is held, the processes reservations name are checked; 0 never checks on a timer.
    readonly holderCheckMs?: number;
    // Where the computer's daemon that keeps the memory pool's ledger is asked (readings/room-ledger.ts), and the pool
    // this sandbox is in, read off its kernel where not said; none, and the gate judges as before the ledger.
    readonly pool?:
        | {
              readonly door: LedgerDoor;
              readonly of?: () => Promise<PoolOf | undefined>;
              readonly now?: () => number;
              readonly answerMs?: number;
              readonly renewMs?: number;
          }
        | undefined;
} = {}): ResourceBudget => {
    const reservations = new Map<string, Reservation>();
    // The person's work short of room here now, for the ledger.
    const short = new Map<object, { readonly bytes: number; readonly until: number }>();
    // The last claim each request made, to drop where nobody is left to take it.
    const claimOf = new WeakMap<AdmitRequest, string>();
    const running = runningWork(alive);
    const disk = diskPatience();
    let nextId = 0;
    const { recent, take: reading } = createReadings(read, now);
    // Who has been warned this spell; a spell ends at the first reading with room for a person's turn.
    const warned = new Set<string>();
    // A person told their work is short of room, kept free by the other sandboxes until they go ahead (`personShort`).
    const personTold = new Map<string, () => void>();

    const slotless = (held: Reservation): boolean => held.pid !== undefined && held.lane !== undefined && running.behind(held.pid, held.lane);
    // A reservation let go: the computer's daemon is told what this sandbox holds now.
    const forget = (id: string): void => {
        reservations.delete(id);
        ledger?.changed();
    };
    const live = (at: number): Reservation[] => {
        for (const [id, held] of reservations) {
            if ((at - held.at >= RESERVATION_MS && !slotless(held)) || (held.pid !== undefined && !alive(held.pid, held.startTicks))) {
                forget(id);
            }
        }
        return [...reservations.values()];
    };
    /* WORK ADMITTED AHEAD OF ITS SLOT HOLDS NOTHING YET (2026-12-26). queue-run asks for memory first and for a slot of its
       pool after, so on the evening the sandbox ran out seven `lsp diag` runs were admitted to a pool of two: five held
       room for ninety seconds that nothing used, while other work waited for it (waits that began behind reserved room
       began behind a mean 7.5 GiB of it), and then started with none held. As many of a pool as run at once hold their
       price; one behind them does from when it is among them, on the reading of that moment. */
    const localHeld = (taken: Taken, except?: string, toldOnly = false): number => {
        const counted = countedBytesOf(taken.reading);
        const holding = live(taken.at).filter((held) => {
            if (held.place !== "local" || (except !== undefined && held.owner === except) || (toldOnly && held.pending)) {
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
        supersede(reservations, held === undefined ? undefined : new Set(held.agents.keys()), forget);
        const snapshot = snapshotFrom(taken, localHeld(taken));
        const agents = agentRoomOf(held, freeBytesOf(taken.reading), snapshot.reservedBytes);
        return { ...snapshot, ...opt("agents", agents), ...opt("neighbours", ledger?.neighbours()) };
    };

    // What one more of the request holds: `costBytes` where that is not its class's price (an agent turn's envelope).
    const priceOf = (request: AdmitRequest, costBytes?: number): number =>
        costBytes ?? (request.size === undefined ? WORKLOAD_COST_BYTES[request.workload] : costBytesOf(request.workload, request.size));

    // A claim held here starts running as admitted work: its process counts among those whose memory comes back.
    const started = (held: Reservation): void => {
        held.pending = false;
        if (held.pid !== undefined && held.place === "local") {
            running.add(held.pid, held.lane, held.startTicks);
        }
        ledger?.changed();
    };

    // `taken` is the reading the admission was judged on, or only its time where none was (work sent to a runner);
    // `costBytes` what it was priced at where that is not its class's price (an agent turn's envelope). A `pending` claim
    // is being judged by the computer's daemon: counted here, it runs only once that has answered (`started`).
    const claim = (request: AdmitRequest, taken: Taken | { readonly at: number; readonly reading?: undefined }, costBytes?: number, pending = false): string => {
        const { at } = taken;
        nextId += 1;
        const id = String(nextId);
        // A pid this daemon cannot see (another pid namespace) would read as exited at once: the timed hold stands.
        const startTicks = request.startTicks ?? (request.pid === undefined ? undefined : processIdentity(request.pid)?.startTimeTicks);
        const pid = request.pid !== undefined && alive(request.pid, startTicks) ? request.pid : undefined;
        const held: Reservation = {
            owner: request.owner,
            pending: true,
            workload: request.workload,
            place: request.where ?? "local",
            bytes: priceOf(request, costBytes),
            at,
            pid,
            startTicks,
            lane: request.lane,
            countedAt: taken.reading === undefined ? undefined : countedBytesOf(taken.reading),
            ticket: request.forTurn === true && request.owner !== undefined,
        };
        reservations.set(id, held);
        claimOf.set(request, id);
        if (!pending) {
            started(held);
        }
        return id;
    };

    // What this sandbox tells the computer's daemon of itself (readings/room-ledger.ts OwnShare): what admitted work still
    // holds off the newest reading, and what a person's work here is short of.
    const own = (): OwnShare => {
        const at = now();
        const taken = recent.at(-1);
        const counting = live(at).filter((held) => held.place === "local" && !held.pending && !slotless(held));
        let waitingBytes = 0;
        for (const [key, waiting] of short) {
            if (waiting.until <= at) {
                short.delete(key);
            } else {
                waitingBytes += waiting.bytes;
            }
        }
        return { heldBytes: taken === undefined ? counting.reduce((sum, held) => sum + held.bytes, 0) : localHeld(taken, undefined, true), waitingBytes };
    };
    const ledger: RoomLedger | undefined = pool === undefined ? undefined : createRoomLedger({ door: pool.door, own, pool: pool.of, now: pool.now, answerMs: pool.answerMs, renewMs: pool.renewMs });

    // A person's work short of room here, kept free by the others until `until` or until the returned end is called.
    const personShort = (bytes: number, until: number): (() => void) => {
        const key = {};
        short.set(key, { bytes, until });
        ledger?.changed();
        return () => {
            if (short.delete(key)) {
                ledger?.changed();
            }
        };
    };

    // A kept admission for this owner, taken once: the door's answer for work admitted before its turn began, or before its
    // workspace was set up. A door that keeps it for the next (`forTurn`) leaves it kept. Held whole from here either way:
    // none of what the reading has grown by meanwhile is work that had not started.
    const redeem = ({ owner, forTurn }: AdmitRequest, at: number): boolean => {
        const kept = owner === undefined ? undefined : live(at).find((held) => held.owner === owner && held.ticket);
        if (kept === undefined) {
            return false;
        }
        const latest = recent.at(-1);
        kept.ticket = forTurn === true;
        kept.at = at;
        kept.countedAt = latest === undefined ? kept.countedAt : countedBytesOf(latest.reading);
        ledger?.changed();
        return true;
    };

    // What the other sandboxes on this pool count for in a request's verdict, by the ledger's last answer (see
    // FAST_ROOM_BYTES above): what others took lately, what the others hold past that, and what a person waits on there
    // for work nobody waits on here; with no answer, what others took alone, as before the ledger.
    interface Others {
        readonly tookBytes: number | undefined;
        readonly heldBytes: number;
        readonly waitingBytes: number;
        readonly sandboxes: number;
    }
    const othersFor = (request: AdmitRequest, taken: Taken): Others => {
        const neighbours = ledger?.neighbours();
        return {
            // A person's turn is judged on what there is, never on a guess at what others will take.
            tookBytes: request.attended ? undefined : othersGrowthOf(taken, recent),
            heldBytes: neighbours?.heldBytes ?? 0,
            waitingBytes: neighbours === undefined || forPerson(request) ? 0 : neighbours.waitingBytes,
            sandboxes: neighbours?.sandboxes ?? 0,
        };
    };
    // Everything the others count for, the larger of what they took and what they hold, beside what their people wait on.
    const keptFor = (others: Others): number => Math.max(others.tookBytes ?? 0, others.heldBytes) + others.waitingBytes;

    // The claim the computer's daemon judges before admitted work starts: work nobody waits on, where the pool's room after
    // it is short of one more large command per sandbox claiming there. Undefined starts it at once.
    const poolClaimOf = (
        request: AdmitRequest,
        taken: Taken,
        others: Others,
        judged: RoomJudgement,
        reservedBytes: number,
        bytes: number,
    ): RoomClaim | undefined => {
        const available = taken.reading.availableBytes;
        if (ledger === undefined || forPerson(request) || available === undefined || !ledger.asks()) {
            return undefined;
        }
        const after = available - keptFor(others) - reservedBytes - judged.needBytes;
        if (judged.needBytes <= FAST_ROOM_BYTES && after >= FAST_ROOM_BYTES * Math.max(1, others.sandboxes)) {
            return undefined;
        }
        return { bytes, needBytes: judged.needBytes, availableBytes: Math.max(0, available), tookBytes: others.tookBytes ?? 0, person: false };
    };

    // One verdict on one reading, with no await between it and the claim, so the next request's verdict counts this one.
    // `settled` where the computer's daemon has already answered for this request: its claim is not asked again.
    const decide = (request: AdmitRequest, taken: Taken, settled = false): { readonly judged: RoomJudgement; readonly asked?: { readonly id: string; readonly claim: RoomClaim } } => {
        const lease = leaseFor(request, leases());
        supersede(reservations, lease?.owners, forget);
        const seen = leasedTurn(request) ? steadyHostOf(taken, recent) : taken.reading;
        // A person's work is judged on what there is; the rest also on what others on this machine are taking of it. Both
        // count what the other sandboxes on its memory pool hold.
        const others = othersFor(request, taken);
        const othersHeldBytes = keptFor(others) - (others.tookBytes ?? 0);
        const judgedOn: MemoryReading =
            others.tookBytes === undefined ? { ...seen, othersHeldBytes } : { ...seen, othersTookBytes: others.tookBytes, othersHeldBytes };
        // A turn due at a moment, past its grace: priced at its envelope, but the other turns' leases no longer hold it.
        const overdue = lease !== undefined && request.dueAt !== undefined && taken.at >= request.dueAt + ON_TIME_LEASE_GRACE_MS;
        const held = overdue ? { ...lease, heldBytes: 0 } : lease;
        const reserved = localHeld(taken, request.owner);
        let judged = verdictOf(request, judgedOn, reserved, held);
        if (judged.disk === true && disk.over(request, taken.at)) {
            judged = verdictOf(request, { ...judgedOn, ioStallPercent: 0, ioStallSustainedPercent: 0 }, reserved, held);
        }
        if (judged.verdict !== "run") {
            return { judged };
        }
        disk.done(request);
        const bytes = priceOf(request, lease?.costBytes);
        const pooled = settled ? undefined : poolClaimOf(request, taken, others, judged, reserved, bytes);
        const id = claim(request, taken, lease?.costBytes, pooled !== undefined);
        return pooled === undefined ? { judged } : { judged, asked: { id, claim: pooled } };
    };

    // A claim nobody is left to take (its caller hung up, or its hold ended while the computer's daemon answered) is let go.
    const dropFor = (request: AdmitRequest): void => {
        const id = claimOf.get(request);
        if (id !== undefined && reservations.has(id)) {
            forget(id);
        }
    };

    // The verdict, with the claim it made judged by the computer's daemon where it asked for that: granted, or no answer
    // in time (the gate fails open), and the work starts; refused, the claim is let go and the request judged again on
    // the ledger's newer answer, which holds it as the daemon did. Answered at once where nothing was asked, so a look
    // judges its whole queue on one reading without a pause between two waiters, as before the ledger.
    const decideHeld = (request: AdmitRequest, taken: Taken): RoomJudgement | Promise<RoomJudgement> => {
        const { judged, asked } = decide(request, taken);
        return asked === undefined || ledger === undefined ? judged : confirmed(request, taken, judged, asked, ledger);
    };
    const confirmed = async (
        request: AdmitRequest,
        taken: Taken,
        judged: RoomJudgement,
        asked: { readonly id: string; readonly claim: RoomClaim },
        daemon: RoomLedger,
    ): Promise<RoomJudgement> => {
        const granted = await daemon.confirm(asked.claim);
        const held = reservations.get(asked.id);
        if (granted === false) {
            if (held !== undefined) {
                reservations.delete(asked.id);
            }
            return decide(request, taken, true).judged;
        }
        if (held !== undefined) {
            started(held);
        }
        if (request.wait?.signal?.aborted === true) {
            dropFor(request);
        }
        return judged;
    };

    const sampling = samplingOf(sampleMs, () => {
        sampleOnce(() => reading(), holds);
        ledger?.refresh();
    });
    const holds = createHolds({
        take: async (fresh, forHost) => {
            const [taken] = await Promise.all([reading(fresh ? 0 : REUSE_MS, forHost), ledger?.renewed(HELD_LEDGER_MS)]);
            return taken;
        },
        decide: decideHeld,
        abandoned: dropFor,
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
        again: async () => await decideHeld(request, recent.at(-1) ?? taken),
        claimShort: () => {
            claim(request, { at: now(), reading: (recent.at(-1) ?? taken).reading });
        },
    });

    // The first verdict on a request, and the reading it was reached on. One that would hold work on the host's last
    // heartbeat is taken again on what the host says now (readings/room-readings.ts HOST_HELD_MAX_AGE_MS), after the work
    // already waiting, which that reading is theirs to judge first.
    const judgeFirst = async (request: AdmitRequest): Promise<{ readonly taken: Taken; readonly judged: RoomJudgement }> => {
        const taken = await reading();
        if (personHasRoom(taken)) {
            warned.clear();
        }
        const judged = await decideHeld(request, taken);
        if (judged.verdict !== "wait" || judged.host !== true) {
            return { taken, judged };
        }
        const asked = await reading(REUSE_MS, true);
        if (request.wait !== undefined) {
            await holds.settle();
        }
        return { taken: asked, judged: await decideHeld(request, asked) };
    };

    const admit = async (request: AdmitRequest): Promise<Admission> => {
        const startedAt = now();
        // Work that runs on a runner takes nothing from this sandbox, so this sandbox has no say in it.
        if (request.where !== undefined && request.where !== "local") {
            claim(request, { at: startedAt });
            return { verdict: "run", waitedMs: 0 };
        }
        if (redeem(request, startedAt)) {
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
            if (request.goAhead === true || warned.has(who)) {
                personTold.get(who)?.();
                personTold.delete(who);
                claim(request, taken);
                return { verdict: "run", waitedMs: 0 };
            }
            warned.add(who);
            personTold.get(who)?.();
            personTold.set(who, personShort(judged.needBytes, now() + PERSON_WAIT_MS));
            return { verdict: "refuse", message: `${diagnosis}. ${STAKES}`, ...(judged.memory === undefined ? {} : { memory: judged.memory }), waitedMs: 0 };
        }
        if (request.wait === undefined) {
            return { verdict: "wait", message: diagnosis, waitedMs: 0 };
        }
        // A child of a turn a person is watching is that person's work, short of room for as long as it is held.
        const ends = forPerson(request) ? personShort(judged.needBytes, Number.POSITIVE_INFINITY) : undefined;
        try {
            return await holdFor(holds, request, { judged, diagnosis }, { startedAt, now, deadlineMs: waitDeadlineMs, intervalMs: waitIntervalMs, ...ledgerFor(request, taken) });
        } finally {
            ends?.();
        }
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
                ledger?.changed();
                holds.look(true);
            }
        },
        stop: () => {
            sampling.stop();
            holds.stop();
            ledger?.stop();
        },
    };
};
