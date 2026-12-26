import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { RoomClaim, RoomLedgerAnswer, RoomLedgerAsk } from "@intentic/sandbox-contract/schemas/room-ledger";

/* WHAT THE OTHER SANDBOXES ON THIS MEMORY POOL HOLD, AS THE COMPUTER'S DAEMON KEEPS IT (2026-12-26). The gate
   (resource-budget.ts) admits work on the memory its kernel has available at that moment, and the sandboxes beside it in
   the same VM do the same, each blind to what the others have just admitted and are about to grow into. The computer's
   daemon (@intentic/machine, device/sandbox-rounds/room-ledger/) keeps one ledger for all of them; this is the gate's
   side of it:
   - what this sandbox holds for work it admitted (`own`) is told to the daemon when it changes and every RENEW_MS while
     there is anything to tell, and the daemon answers with what the others on the same pool hold, as totals;
   - the gate reads the last answer without waiting (`neighbours`), while it is younger than FRESH_MS;
   - where room on the pool is tight, a claim is judged by the daemon before the work starts (`confirm`): one at a time
     there, so two gates asking in the same instant cannot both have the last room;
   - work held for room reads an answer no older than a second at each look (`renewed`): held work waits anyway, and a
     neighbour letting go is seen at the next look rather than once the last answer has gone stale.
   It fails open: no daemon that keeps a ledger, an older one, no answer within ANSWER_MS or a dropped link each leave the
   gate judging as it did before the ledger existed, and after a missed answer the daemon is not asked again for DOWN_MS,
   so no command waits on it twice. The pool is the kernel the sandbox runs on (its boot id): sandboxes that share one
   share its memory, whatever engine runs them. */

// How long an exchange may take: a link on the same computer answers in milliseconds.
const ANSWER_MS = 1_000;
// After an answer did not come, how long the daemon is left alone and the gate judges without it.
export const DOWN_MS = 60_000;
// How often what this sandbox holds is told again while it holds anything: what it let go reaches the others' held work
// within this and their next look. The computer's daemon forgets an entry not renewed within its own expiry (five of these).
const RENEW_MS = 2_000;
// How old an answer the gate still judges by; an older one is no answer.
export const FRESH_MS = 15_000;
// While the gate is in use, how old an answer may grow before the sampler's next reading asks for a new one.
const REFRESH_MS = 10_000;

/** One exchange with the computer's daemon. */
export type LedgerExchange = (ask: RoomLedgerAsk, signal: AbortSignal) => Promise<RoomLedgerAnswer>;
/** Where an exchange goes now: undefined while no computer's daemon that keeps a ledger can be asked. */
export type LedgerDoor = () => Promise<LedgerExchange | undefined>;

/** What this sandbox tells the ledger of itself (RoomLedgerAskSchema has what each figure is). */
export interface OwnShare {
    readonly heldBytes: number;
    readonly waitingBytes: number;
}

/** What the other sandboxes on this pool hold, as the computer's daemon last answered. */
export interface Neighbours {
    readonly heldBytes: number;
    readonly waitingBytes: number;
    readonly sandboxes: number;
}

/** The kernel this sandbox runs on: its boot id names the memory pool, its memory the caps' share. */
export interface PoolOf {
    readonly pool: string;
    readonly totalBytes: number;
}

export interface RoomLedger {
    /** The last answer while it is fresh; undefined is no ledger, and the gate judges without one. */
    readonly neighbours: () => Neighbours | undefined;
    /** Whether a claim can be judged by the computer's daemon now: none was found missing and none missed an answer lately. */
    readonly asks: () => boolean;
    /** Settles once the last answer is no older than `maxAgeMs`, asking for one where it is; never throws, never waits past ANSWER_MS. */
    readonly renewed: (maxAgeMs: number) => Promise<void>;
    /** The claim judged by the computer's daemon: granted or not, or undefined where no answer came (which starts it). */
    readonly confirm: (claim: RoomClaim) => Promise<boolean | undefined>;
    /** What this sandbox holds changed: told soon, one exchange at a time. */
    readonly changed: () => void;
    /** The gate is in use (a sampler reading): an answer older than REFRESH_MS is asked for again. */
    readonly refresh: () => void;
    readonly stop: () => void;
}

const MEMINFO_TOTAL = /^MemTotal:\s+(\d+)\s+kB$/mu;

/** The kernel's boot id and memory, off procfs; undefined where either cannot be read, which is no ledger. */
const readPool = async (): Promise<PoolOf | undefined> => {
    const [boot, meminfo] = await Promise.all([
        // a kernel that does not say is a sandbox with no pool to share, judged as before the ledger
        readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => ""),
        readFile("/proc/meminfo", "utf8").catch(() => ""),
    ]);
    const pool = boot.trim();
    const kib = Number(MEMINFO_TOTAL.exec(meminfo)?.[1] ?? Number.NaN);
    return pool.length >= 8 && pool.length <= 64 && Number.isFinite(kib) && kib > 0 ? { pool, totalBytes: kib * 1024 } : undefined;
};

const whole = (bytes: number): number => Math.max(0, Math.round(bytes));

// What `promise` settles to within `ms`, else undefined; a failure is undefined too.
const within = async <T>(ms: number, promise: Promise<T>): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
        timer.unref();
    });
    try {
        // a door that cannot be found is no ledger, and the gate judges as before it
        return await Promise.race([promise.catch(() => undefined), late]);
    } finally {
        clearTimeout(timer);
    }
};

export const createRoomLedger = ({
    door,
    own,
    pool = readPool,
    now = () => performance.now(),
    answerMs = ANSWER_MS,
    renewMs = RENEW_MS,
}: {
    readonly door: LedgerDoor;
    // What this sandbox holds now, read as each exchange leaves.
    readonly own: () => OwnShare;
    readonly pool?: (() => Promise<PoolOf | undefined>) | undefined;
    // A clock that never jumps: a PC that slept or a corrected wall clock must not make an old answer fresh.
    readonly now?: (() => number) | undefined;
    readonly answerMs?: number | undefined;
    readonly renewMs?: number | undefined;
}): RoomLedger => {
    const boot = randomUUID();
    let seq = 0;
    let poolOf: Promise<PoolOf | undefined> | undefined;
    let last: { readonly at: number; readonly neighbours: Neighbours } | undefined;
    // Whether the last exchange found a computer's daemon to ask; undefined before the first, which tries.
    let found: boolean | undefined;
    let downUntil = Number.NEGATIVE_INFINITY;
    let askedAt = Number.NEGATIVE_INFINITY;
    let stopped = false;
    let renewal: ReturnType<typeof setTimeout> | undefined;
    // One exchange at a time, in the order asked, so what the daemon applies last is what this sandbox said last.
    let chain: Promise<unknown> = Promise.resolve();
    let reportQueued = false;

    const down = (): boolean => now() < downUntil;
    const fresh = (): Neighbours | undefined => (last !== undefined && now() - last.at <= FRESH_MS && !down() ? last.neighbours : undefined);
    const busy = (share: OwnShare): boolean => share.heldBytes > 0 || share.waitingBytes > 0;

    const scheduleRenewal = (): void => {
        clearTimeout(renewal);
        renewal = undefined;
        if (stopped || down() || !busy(own())) {
            return;
        }
        // allow(product-polling): the computer's daemon forgets a claim nobody renews, which is how one that a sandbox stopped holding ends by itself; only while this sandbox holds anything.
        renewal = setTimeout(() => report(), renewMs);
        renewal.unref();
    };

    // One exchange, whatever it carries; undefined where no answer came. A missed answer leaves the daemon alone for DOWN_MS.
    const exchange = async (claim: RoomClaim | undefined): Promise<RoomLedgerAnswer | undefined> => {
        if (stopped || down()) {
            return undefined;
        }
        poolOf ??= pool();
        const [where, go] = await Promise.all([poolOf, within(answerMs, door())]);
        found = where !== undefined && go !== undefined;
        if (where === undefined || go === undefined) {
            return undefined;
        }
        const share = own();
        seq += 1;
        const ask: RoomLedgerAsk = {
            pool: where.pool,
            boot,
            seq,
            totalBytes: whole(where.totalBytes),
            heldBytes: whole(share.heldBytes),
            waitingBytes: whole(share.waitingBytes),
        };
        if (claim !== undefined) {
            ask.claim = {
                person: claim.person,
                bytes: whole(claim.bytes),
                needBytes: whole(claim.needBytes),
                availableBytes: whole(claim.availableBytes),
                tookBytes: whole(claim.tookBytes),
            };
        }
        askedAt = now();
        try {
            const answer = await go(ask, AbortSignal.timeout(answerMs));
            last = { at: now(), neighbours: { heldBytes: answer.heldBytes, waitingBytes: answer.waitingBytes, sandboxes: answer.sandboxes } };
            return answer;
        } catch {
            // no answer in time, a dropped link or a refusal: the gate judges without the ledger until DOWN_MS has passed
            downUntil = now() + DOWN_MS;
            last = undefined;
            return undefined;
        }
    };

    const queued = <T>(run: () => Promise<T>): Promise<T> => {
        const next = chain.then(run, run);
        chain = next.catch(() => undefined);
        return next;
    };

    // What this sandbox holds, told once whatever is queued behind the exchange in flight.
    const report = (): void => {
        if (reportQueued || stopped) {
            return;
        }
        reportQueued = true;
        void queued(async () => {
            reportQueued = false;
            await exchange(undefined);
            scheduleRenewal();
        });
    };

    return {
        neighbours: fresh,
        asks: () => found !== false && !down() && !stopped,
        renewed: async (maxAgeMs) => {
            if (down() || stopped || found === false || (last !== undefined && now() - last.at <= maxAgeMs)) {
                return;
            }
            await queued(() => exchange(undefined));
            scheduleRenewal();
        },
        confirm: async (claim) => {
            const answer = await queued(() => exchange(claim));
            scheduleRenewal();
            return answer?.granted;
        },
        changed: () => {
            if (!down()) {
                report();
            }
        },
        refresh: () => {
            if (!down() && now() - askedAt >= REFRESH_MS) {
                report();
            }
        },
        stop: () => {
            stopped = true;
            clearTimeout(renewal);
        },
    };
};
