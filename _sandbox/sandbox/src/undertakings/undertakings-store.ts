import { randomBytes, randomUUID } from "node:crypto";
import {
    extensionUndertakingRoot,
    UNDERTAKING_LEASE_DEFAULT_MS,
    UNDERTAKING_LINES_KEPT,
    UNDERTAKING_VALUE_MOST,
    type Undertaking,
    type UndertakingClaim,
    type UndertakingClaimAnswer,
    undertakingFailure,
    type UndertakingHeld,
    type UndertakingOutcome,
    UndertakingOutcomeSchema,
    type UndertakingReport,
    type Undertakings,
    type UndertakingSettle,
    undertakingWithin,
} from "@intentic/sandbox-contract/schemas/undertakings";
import { tokenEquals } from "../auth/token-equals.js";
import { opt } from "../opt.js";

// THE SANDBOX'S RECORD OF LONG WORK A CLIENT STARTED (schemas/undertakings.ts): one record per key, in memory, since
// nothing runs here and a restart ends every claimant's request anyway. Every read walks at most MOST_HELD small records
// and builds nothing per record but its reader's `mine`, so an open window re-reading on each push costs the loop
// microseconds; nothing here touches the disk or yields. A lease runs out by itself: one timer, armed for the soonest
// deadline only while a record waits on one, releases a claimant that stopped renewing as abandoned and forgets a
// settled record once its minutes are up, so a window following the record hears of it with nobody asking. A request the
// daemon serves for a record (`serve`) holds it with no lease at all until it ends, and its end settles the record, so
// work the daemon does to its end leaves its true outcome behind whatever became of the client that started it.

/** How long a settled or abandoned record is kept, so a window following it reads how it ended. */
export const UNDERTAKING_KEPT_MS = 10 * 60_000;

/** The most records held at once. A new claim past it drops the oldest settled one; with none settled it is refused. */
export const MOST_HELD = 500;

/** Who asks: the actor their request is authorized as (auth/principal.ts `actorOf`), and the extension whose token it carries. */
export interface UndertakingCaller {
    readonly actor: string | undefined;
    readonly extension: string | undefined;
}

/** Why a claim, a report or a settle was turned away, for the routes to say in their own status. */
export type UndertakingRefusalReason =
    /** An extension's token named a key outside its own namespace. */
    | "outside"
    /** No record under the key. */
    | "missing"
    /** The lease no longer holds: the record settled, was abandoned, or the key was claimed again. */
    | "stale"
    /** MOST_HELD records run at once. */
    | "full";

export class UndertakingRefused extends Error {
    constructor(
        readonly reason: UndertakingRefusalReason,
        message: string,
    ) {
        super(message);
        this.name = "UndertakingRefused";
    }
}

export interface UndertakingStoreDeps {
    /** The sandbox's clock, in milliseconds. */
    readonly now?: () => number;
    /** A record moved. `milestone` for a claim, a settle and an abandonment, which a reader is waiting on; a report is chatter. */
    readonly changed: (milestone: boolean) => void;
    /** Arms the one timer; answers its disarm. A suite hands its own clock's. */
    readonly wake?: (afterMs: number, run: () => void) => () => void;
}

/** A request the daemon is serving for a record. Until it ends the record holds by itself; how it ends settles it. */
export interface UndertakingServing {
    readonly key: string;
    /** The request answered: the record settles done, the answer its value where it is at most UNDERTAKING_VALUE_MOST of JSON. */
    readonly done: <T>(answer: T) => void;
    /** The request was refused: the record settles failed, its claim's own sentence the title and `message` the detail. */
    readonly failed: (message: string) => void;
}

export interface UndertakingStore {
    readonly list: (caller: UndertakingCaller, under?: string) => Undertakings;
    readonly claim: (caller: UndertakingCaller, input: UndertakingClaim) => UndertakingClaimAnswer;
    /** A report renews the lease. Under a request the daemon served to its end, which settled the record, it is a no-op. */
    readonly report: (caller: UndertakingCaller, input: UndertakingReport) => UndertakingHeld;
    /**
     * Settles the record. A no-op while a request naming it is served, whose end settles it (the claimant's own end, a
     * timeout or a dropped connection, says nothing of the work the daemon is still doing), and after.
     */
    readonly settle: (caller: UndertakingCaller, input: UndertakingSettle) => UndertakingHeld;
    /**
     * A request naming `lease` (UNDERTAKING_HEADER) started: the running record it holds, held by the request until it
     * ends, and the first such request to end settles it. Undefined where no running record in the caller's reach holds
     * that lease, and the request goes on as one naming none.
     */
    readonly serve: (caller: UndertakingCaller, lease: string) => UndertakingServing | undefined;
    /** Disarms the timer: for a suite's end, and a daemon closing. */
    readonly close: () => void;
}

// A record as held: what every reader is shown but its own `mine`, and what only the claimant knows.
interface Held {
    readonly record: Omit<Undertaking, "mine">;
    readonly by: string | undefined;
    readonly lease: string;
    readonly leaseMs: number;
    // The sentence a refusal the daemon settles it with reads as: the claim's `failed`, else its `what`.
    readonly failed: string;
    // serving: a request naming it is being served, which holds it with no lease. settled: such a request's end settled
    // it, and its claimant's own late report or settle leaves it as it is.
    readonly served: "serving" | "settled" | undefined;
}

const defaultWake = (afterMs: number, run: () => void): (() => void) => {
    // allow(product-polling): one timer for the soonest lease or retention deadline, armed only while a record has one
    const timer = setTimeout(run, afterMs);
    timer.unref();
    return () => clearTimeout(timer);
};

// The deadline a held record next changes at by itself: its lease while it runs, its forgetting once it settled.
const deadlineOf = (held: Held): number | undefined => held.record.leaseUntil ?? held.record.keptUntil;

// An extension's token reaches only the keys under `ext/<its id>/`; a person, a panel or a program reaches every key.
const reaches = (caller: UndertakingCaller, key: string): boolean =>
    caller.extension === undefined || undertakingWithin(extensionUndertakingRoot(caller.extension), key);
const guard = (caller: UndertakingCaller, key: string): void => {
    if (!reaches(caller, key)) {
        throw new UndertakingRefused("outside", `an extension claims, reports and settles only keys under ${extensionUndertakingRoot(caller.extension ?? "")}/`);
    }
};
// A record as `caller` reads it: whose it is is the one thing that differs between readers.
const shown = (caller: UndertakingCaller, entry: Held): Undertaking => ({
    ...entry.record,
    mine: entry.by !== undefined && entry.by === caller.actor,
});

// Room for one more record: the oldest settled one goes, or, with every one running, the claim is refused.
const makeRoom = (held: Map<string, Held>): void => {
    if (held.size < MOST_HELD) {
        return;
    }
    let oldest: [string, number] | undefined;
    for (const [key, { record }] of held) {
        if (record.state !== "running" && (oldest === undefined || (record.endedAt ?? 0) < oldest[1])) {
            oldest = [key, record.endedAt ?? 0];
        }
    }
    if (oldest === undefined) {
        throw new UndertakingRefused("full", `${MOST_HELD} pieces of work are already running here`);
    }
    held.delete(oldest[0]);
};

// A key claimed at `at`: a fresh record, and the lease only its claimant is handed.
const claimedAt = (caller: UndertakingCaller, input: UndertakingClaim, at: number): Held => {
    const leaseMs = input.leaseMs ?? UNDERTAKING_LEASE_DEFAULT_MS;
    return {
        by: caller.actor,
        lease: randomBytes(24).toString("base64url"),
        leaseMs,
        failed: input.failed ?? input.what,
        served: undefined,
        record: {
            key: input.key,
            id: randomUUID(),
            what: input.what,
            state: "running",
            lines: [],
            startedAt: at,
            updatedAt: at,
            leaseUntil: at + leaseMs,
            ...opt("tag", input.tag),
            ...opt("progress", input.progress),
            ...opt("expectedMs", input.expectedMs),
            ...opt("giveUpMs", input.giveUpMs),
        },
    };
};

// A running record told where its work got at `at`, its lease renewed unless a request it names holds it.
const reportedAt = (entry: Held, input: UndertakingReport, at: number): Held => {
    const lines = input.lines === undefined || input.lines.length === 0 ? entry.record.lines : [...entry.record.lines, ...input.lines].slice(-UNDERTAKING_LINES_KEPT);
    const leaseUntil = entry.served === "serving" ? undefined : at + entry.leaseMs;
    return { ...entry, record: { ...entry.record, lines, updatedAt: at, ...opt("leaseUntil", leaseUntil), ...opt("progress", input.progress) } };
};

// A running record settled at `at` with its outcome, kept for UNDERTAKING_KEPT_MS from then.
const settledAt = (entry: Held, outcome: UndertakingOutcome, at: number): Held => {
    const { leaseUntil: _held, ...rest } = entry.record;
    const ended = outcome.state === "done" ? opt("value", outcome.value) : { failure: outcome.failure };
    return { ...entry, record: { ...rest, ...ended, state: outcome.state, updatedAt: at, endedAt: at, keptUntil: at + UNDERTAKING_KEPT_MS } };
};

// A running record a request now holds: no lease runs out under it while the request is served.
const servedFrom = (entry: Held): Held => {
    const { leaseUntil: _held, ...record } = entry.record;
    return { ...entry, served: "serving", record };
};

// A request's answer as a record keeps it: its JSON, where it has one and it is at most UNDERTAKING_VALUE_MOST.
const answerOf = <T>(answer: T): UndertakingOutcome => {
    let text: string | undefined;
    try {
        text = JSON.stringify(answer);
    } catch {
        text = undefined;
    }
    const done = text === undefined || text.length > UNDERTAKING_VALUE_MOST ? undefined : UndertakingOutcomeSchema.safeParse({ state: "done", value: JSON.parse(text) });
    return done?.success === true ? done.data : { state: "done" };
};

// The one timer, armed for the soonest deadline (left alone when it already fires at that one), which runs `fire`.
const deadlineTimer = (wake: NonNullable<UndertakingStoreDeps["wake"]>, now: () => number, fire: () => void) => {
    let disarm: (() => void) | undefined;
    let armedAt: number | undefined;
    const close = (): void => {
        disarm?.();
        disarm = undefined;
        armedAt = undefined;
    };
    const arm = (soonest: number | undefined): void => {
        if (soonest === armedAt) {
            return;
        }
        close();
        armedAt = soonest;
        if (soonest !== undefined) {
            disarm = wake(Math.max(0, soonest - now()), () => {
                disarm = undefined;
                armedAt = undefined;
                fire();
            });
        }
    };
    return { arm, close };
};

// The soonest deadline any record in `held` waits on.
const soonestOf = (held: ReadonlyMap<string, Held>): number | undefined => {
    let first: number | undefined;
    for (const entry of held.values()) {
        const deadline = deadlineOf(entry);
        if (deadline !== undefined && (first === undefined || deadline < first)) {
            first = deadline;
        }
    }
    return first;
};

// Releases every claimant in `held` whose lease ran out by `at` as abandoned, and forgets every record past its keeping;
// true where one was released. A record a request holds has no lease, so it is never released.
const lapse = (held: Map<string, Held>, at: number): boolean => {
    let abandoned = false;
    for (const [key, entry] of held) {
        const { record } = entry;
        if (record.state === "running" && record.leaseUntil !== undefined && record.leaseUntil <= at) {
            const { leaseUntil: _ran, ...rest } = record;
            held.set(key, { ...entry, record: { ...rest, state: "abandoned", endedAt: at, updatedAt: at, keptUntil: at + UNDERTAKING_KEPT_MS } });
            abandoned = true;
        } else if (record.state !== "running" && record.keptUntil !== undefined && record.keptUntil <= at) {
            held.delete(key);
        }
    }
    return abandoned;
};

// The running record in `held` that `lease` holds, if any: a scan of at most MOST_HELD, each compared in constant time.
const holdingIn = (held: ReadonlyMap<string, Held>, lease: string): Held | undefined => {
    for (const entry of held.values()) {
        if (entry.record.state === "running" && tokenEquals(entry.lease, lease)) {
            return entry;
        }
    }
    return undefined;
};

export const createUndertakingStore = ({ now = Date.now, changed, wake = defaultWake }: UndertakingStoreDeps): UndertakingStore => {
    const held = new Map<string, Held>();
    // Lets go of what ran out, then arms the timer for the next deadline. Run before every answer, so an answer never
    // shows a lease that has already run out.
    const sweep = (): void => {
        const abandoned = lapse(held, now());
        timer.arm(soonestOf(held));
        if (abandoned) {
            changed(true);
        }
    };
    const timer = deadlineTimer(wake, now, sweep);
    // Files `entry` under its key and arms the timer for it; `milestone` as `changed` takes it, undefined for no news.
    const file = (entry: Held, milestone: boolean | undefined): Held => {
        held.set(entry.record.key, entry);
        timer.arm(soonestOf(held));
        if (milestone !== undefined) {
            changed(milestone);
        }
        return entry;
    };

    // The claimant's own record under `key`: running, or settled by a request the daemon served for it; else the
    // refusal saying why it is neither.
    const claimed = (caller: UndertakingCaller, key: string, lease: string): Held => {
        guard(caller, key);
        sweep();
        const entry = held.get(key);
        if (entry === undefined) {
            throw new UndertakingRefused("missing", `nothing is claimed under ${key}`);
        }
        if ((entry.record.state !== "running" && entry.served !== "settled") || !tokenEquals(entry.lease, lease)) {
            throw new UndertakingRefused("stale", `that claim of ${key} no longer holds: it settled, was abandoned, or the key was claimed again`);
        }
        return entry;
    };
    // The claimant's word on its record: moves a running one (filed with `milestone`), and leaves one a served request
    // settled as it is.
    const heard = (caller: UndertakingCaller, entry: Held, moved: (entry: Held, at: number) => Held, milestone: boolean | undefined): UndertakingHeld => ({
        undertaking: shown(caller, entry.record.state === "running" ? file(moved(entry, now()), milestone) : entry),
    });
    // The record served under `key` as `id`, settled with `outcome` unless it already settled or was claimed again.
    const servedEnd = (key: string, id: string, outcome: (entry: Held) => UndertakingOutcome): void => {
        const entry = held.get(key);
        if (entry?.record.id === id && entry.record.state === "running") {
            file({ ...settledAt(entry, outcome(entry), now()), served: "settled" }, true);
        }
    };

    return {
        list: (caller, under) => {
            sweep();
            const undertakings: Undertaking[] = [];
            for (const [key, entry] of held) {
                if (reaches(caller, key) && (under === undefined || undertakingWithin(under, key))) {
                    undertakings.push(shown(caller, entry));
                }
            }
            return { undertakings: undertakings.toSorted((a, b) => a.startedAt - b.startedAt), now: now() };
        },
        claim: (caller, input) => {
            guard(caller, input.key);
            sweep();
            const going = held.get(input.key);
            if (going?.record.state === "running") {
                return { claim: input.join === true ? "joined" : "refused", undertaking: shown(caller, going) };
            }
            if (going === undefined) {
                makeRoom(held);
            }
            const entry = file(claimedAt(caller, input, now()), true);
            return { claim: "claimed", undertaking: shown(caller, entry), lease: entry.lease, serves: true };
        },
        // A bare renewal moves nothing a reader draws, so it is no news.
        report: (caller, input) => {
            const said = input.progress !== undefined || (input.lines?.length ?? 0) > 0;
            return heard(caller, claimed(caller, input.key, input.lease), (entry, at) => reportedAt(entry, input, at), said ? false : undefined);
        },
        settle: (caller, input) => {
            const entry = claimed(caller, input.key, input.lease);
            return entry.served === "serving" ? { undertaking: shown(caller, entry) } : heard(caller, entry, (ended, at) => settledAt(ended, input.outcome, at), true);
        },
        // Holding it drops its lease, which a reader's readout shows, so it is chatter rather than no news.
        serve: (caller, lease) => {
            sweep();
            const entry = holdingIn(held, lease);
            if (entry === undefined || !reaches(caller, entry.record.key)) {
                return undefined;
            }
            const { key, id } = entry.record;
            file(servedFrom(entry), false);
            return {
                key,
                done: (answer) => servedEnd(key, id, () => answerOf(answer)),
                failed: (message) => servedEnd(key, id, (ended) => ({ state: "failed", failure: undertakingFailure(ended.failed, message) })),
            };
        },
        close: () => timer.close(),
    };
};
