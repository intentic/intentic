import { SingleFlight, within } from "@intentic/base/async";
import type { AccountUsage, AllowanceGroup, UsageContradiction, WindowGates } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { ModelRef } from "@intentic/sandbox-contract/models/plan-pools";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Logger } from "pino";
import type { AccountUsageStore } from "./account-usage.js";
import type { SpendPace } from "./pace/spend-pace.js";
import type { ParkedRead, UsageParkStore } from "./usage-parks.js";
import { sweptReadings } from "./drift/continuity.js";
import { createFailureTracker } from "../retry/failure-backoff.js";

// One headroom service for every provider: readings are triggered by what happened (a turn settling, a refusal, a
// screen opening, a re-measure press) via `refresh(scope, maxAge)`, not on a timer, with an idle floor (`start`) for a
// quiet sandbox that holds an account to read. A source contributes targets (account + reader); every landed reading is
// announced via `onChange`.

export interface HeadroomReading {
    // The account's allowance groups as its reader placed them; empty where the read found no figure.
    readonly groups: readonly AllowanceGroup[];
    // The active plan where the provider identifies it, even when it publishes no usage figure.
    readonly freeTier?: boolean | undefined;
    // Models the provider explicitly disabled for this account. Retires their saved windows even without a new quota figure.
    readonly unavailableModels?: WindowGates | undefined;
    // Individual models disabled on this account, by exact id. Empty clears the previous list.
    readonly disabledModels?: readonly string[] | undefined;
    // Models the provider lists as retired (AccountUsage.retiredModels). Empty says none is; absent, that it was not read.
    readonly retiredModels?: readonly string[] | undefined;
    // Paid credits stand behind the plan, so a turn answered past it may have been billed (AccountUsage.paidCredits).
    readonly paidCredits?: boolean | undefined;
    // Endpoint's own stay-away on a 429, in ms; must not be retried on the next trigger while it holds.
    readonly retryAfterMs?: number;
    // Why a read that found nothing failed, in the provider's words. Optional because every failure is recorded whether
    // or not the reader could say why (readOne): this only improves the words.
    readonly failure?: string;
}

export interface HeadroomTarget {
    // Account's key in the shared store: a Claude account id, or `${provider}:${authFile}` for a routed one.
    readonly key: string;
    readonly provider: AgentProvider;
    // A reading with no group, tier or availability verdict keeps the last snapshot.
    readonly read: () => Promise<HeadroomReading>;
    // This endpoint's own read budget: the shortest interval a background trigger may re-read it at, whatever
    // freshness that trigger asked for. A re-measure someone is watching (`maxAgeMs: 0`) is not held to it.
    readonly minAgeMs?: number;
    // The reader vouches each reading names every pool the account has: a pool one reading named and the next does not
    // is the provider's change, kept and marked missing, never dropped. Unset for a source that cannot vouch for that.
    readonly whole?: boolean;
    // The models this account serves, where the source knows them. Each reading is checked against them, so a model no
    // pool gates is said (`uncovered`) rather than read as covered by whatever pools there are.
    readonly served?: () => Promise<readonly ModelRef[]>;
}

export interface HeadroomSource {
    readonly targets: () => Promise<readonly HeadroomTarget[]>;
}

export interface RefreshScope {
    // Only these providers' targets; absent means every provider.
    readonly providers?: readonly AgentProvider[];
    // Only this account's target; absent means every account in scope.
    readonly account?: string;
}

export interface RefreshOptions {
    readonly scope?: RefreshScope;
    // How old a reading may be before another round-trip is worth it; 0 means something just happened.
    readonly maxAgeMs?: number;
    // Resolve after this long even without a landed read; a waiting page gets what it has, else the sweep.
    readonly withinMs?: number;
    // Someone pressed something and is watching the number: the only thing that spends a target's own read budget
    // (`minAgeMs`) ahead of schedule. Never set by an automatic trigger, however fresh it wants the reading — a
    // refusal, a settled turn and a warm-up all recur on their own, and together they outrun any endpoint's budget.
    readonly watched?: boolean;
}

/** An account whose provider is holding reads off, and the instant it may be asked again. */
export interface HeldTarget {
    readonly provider: AgentProvider;
    readonly account: string;
    // Epoch ms; the endpoint's own retry-after, so a screen can say when the number can move.
    readonly until: number;
}

export interface HeadroomService {
    readonly refresh: (options?: RefreshOptions) => Promise<void>;
    // Targets a provider is currently rate-limiting; what a re-measure could not read, and why nothing moved.
    readonly held: () => readonly HeldTarget[];
    // Whether this account's provider is holding reads off right now, for a reader of the same endpoint that does not
    // come through the sweep (claude-limit-reset.ts). Without it the park bounds one caller and the other spends the
    // budget it was protecting.
    readonly parked: (account: string) => Promise<boolean>;
    // Arms the same park from such a reader's own 429, so one refusal is honoured by every caller.
    readonly park: (provider: AgentProvider, account: string, forMs: number) => Promise<void>;
    // Records a reading obtained elsewhere (a turn's stream, a provider's push) exactly as a swept one; provider rides
    // along since the store key alone doesn't say whose row it is.
    readonly record: (provider: AgentProvider, account: string, usage: AccountUsage) => Promise<void>;
    readonly clear: (provider: AgentProvider, account: string) => Promise<void>;
    // Marks a reading a turn was answered against (AccountUsageStore.contradict) and announces it; true when marked.
    readonly contradict: (provider: AgentProvider, account: string, contradiction: UsageContradiction, takenBefore: number) => Promise<boolean>;
    readonly read: AccountUsageStore["read"];
    // Fires on every write, with the account's new snapshot, or undefined when cleared; for a new reading, also the
    // snapshot it replaced, so a listener can tell what moved (drift/allowance-grew.ts).
    readonly onChange: (listener: ChangeListener) => () => void;
    // Idle floor: one sweep now, then one whenever a reading has gone `idleMs` without a trigger, while the last sweep
    // listed an account to read. A sweep that lists none lets the floor go; the next one that lists one arms it again.
    readonly start: (idleMs?: number) => () => void;
}

// Under this, a reading is current enough that another round-trip tells us nothing new.
export const FRESH_MS = 60_000;
// Idle floor: long, since anything that changes a reading already triggers its own read.
const IDLE_MS = 15 * 60_000;
// Bounds parallel reads so a refresh across dozens of accounts doesn't self-inflict a rate limit.
const CONCURRENCY = 4;
// Waits between background reads of an account whose reads keep failing: doubling from a minute
// to an hour. A read someone is watching is not held to it.
const FAILURE_BACKOFF = { floorMs: 60_000, capMs: 60 * 60_000 };

// What hears every write: the account's snapshot now, and for a new reading the one it replaced (undefined for a first
// reading, a failed read's mark, a contradiction or a clear).
export type ChangeListener = (provider: AgentProvider, account: string, usage: AccountUsage | undefined, replaced?: AccountUsage) => void;

// Reads what one sweep found due, CONCURRENCY at a time. The count of reads `begun` per target is noted as the sweep
// decides, and a read another sweep began after that moment began after this sweep's caller asked: its reading is this
// caller's too, waited for while in flight and already answered once landed. Two sweeps that met (a screen arriving
// beside a settled turn) each queued the same accounts, and the later one re-read every account the earlier had not
// reached yet, right behind it, spending the endpoint's budget twice.
const readDue = async (
    due: readonly HeadroomTarget[],
    reads: {
        readonly begun: ReadonlyMap<string, number>;
        readonly inFlight: SingleFlight<string, void>;
        readonly readOne: (target: HeadroomTarget, watched: boolean) => Promise<void>;
        readonly watched: boolean;
    },
): Promise<void> => {
    const decided = new Map(due.map((target) => [target.key, reads.begun.get(target.key) ?? 0]));
    const pending = [...due];
    const worker = async (): Promise<void> => {
        for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
            if ((reads.begun.get(next.key) ?? 0) !== decided.get(next.key)) {
                await reads.inFlight.joined(next.key);
                continue;
            }
            await reads.readOne(next, reads.watched);
        }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker));
};

interface ChangeFeed {
    readonly announce: ChangeListener;
    readonly onChange: (listener: ChangeListener) => () => void;
}

// Who hears of every write; one listener that throws is logged and never stops the others.
const changeListeners = (logger: Logger): ChangeFeed => {
    const listeners = new Set<ChangeListener>();
    return {
        announce: (provider, account, usage, replaced) => {
            for (const listener of listeners) {
                try {
                    listener(provider, account, usage, replaced);
                } catch (error) {
                    logger.warn({ err: error, account }, "headroom: a change listener threw");
                }
            }
        },
        onChange: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};

const inScope = (target: HeadroomTarget, scope: RefreshScope | undefined): boolean =>
    (scope?.providers === undefined || scope.providers.includes(target.provider)) && (scope?.account === undefined || scope.account === target.key);

// What a sweep reads, of the targets in scope: none a park holds off, none backing off a failure unless someone is watching,
// and none read within its bound. A re-measure someone is watching asks for zero and gets it; every other trigger is held
// to the endpoint's own budget however fresh it asked for, since a trigger that outruns it spends the account's allowance
// to read the same number. Beside them, the ones a park is holding off.
const dueOf = (
    targets: readonly HeadroomTarget[],
    options: RefreshOptions & { readonly maxAgeMs: number },
    at: { readonly now: number; readonly parkedUntil: (key: string) => number; readonly lastAsked: (key: string) => number; readonly failureDue: (key: string) => boolean },
) => {
    const watched = options.watched === true;
    const bound = (target: HeadroomTarget): number => (watched ? options.maxAgeMs : Math.max(options.maxAgeMs, target.minAgeMs ?? 0));
    const scoped = targets.filter((target) => inScope(target, options.scope));
    return {
        // `>=`, so a bound of zero reads it regardless of the clock, as the caller meant.
        due: scoped.filter((target) => at.parkedUntil(target.key) <= at.now && (watched || at.failureDue(target.key)) && at.now - at.lastAsked(target.key) >= bound(target)),
        parked: scoped.filter((target) => at.parkedUntil(target.key) > at.now),
    };
};

// One read per parked account, armed for the instant its park lifts; a second press before then arms nothing more.
// Unref'd: a read owed to a screen must never hold the process open.
const parkWakes = (read: (target: HeadroomTarget) => void) => {
    const armed = new Map<string, ReturnType<typeof setTimeout>>();
    return {
        arm: (target: HeadroomTarget, until: number): void => {
            if (armed.has(target.key)) {
                return;
            }
            const timer = setTimeout(() => {
                armed.delete(target.key);
                read(target);
            }, Math.max(0, until - Date.now()));
            timer.unref();
            armed.set(target.key, timer);
        },
    };
};

// Writes a reading, each window with when it would run out at its pace (pace/spend-pace.ts), and announces what the store now
// holds, which it may have added to (drift/continuity.ts), beside what it held. `pressed`: somebody pressed for this read, so it is the provider's answer as it stands now.
const recorder =
    (store: AccountUsageStore, pace: SpendPace, announce: ChangeListener) =>
    async (provider: AgentProvider, account: string, usage: AccountUsage, options: { readonly whole?: boolean; readonly pressed?: boolean } = {}): Promise<void> => {
        const replaced = (await store.read())[account];
        const paced = await pace.noted(provider, account, usage);
        await store.record(account, paced, options);
        announce(provider, account, (await store.read())[account] ?? paced, replaced);
    };

export interface HeadroomDeps {
    readonly store: AccountUsageStore;
    readonly parks: UsageParkStore;
    readonly pace: SpendPace;
    readonly sources: readonly HeadroomSource[];
    readonly logger: Logger;
}

export const createHeadroomService = (deps: HeadroomDeps): HeadroomService => {
    // When each target was last asked, not answered; bounds retries of a failing read the store can't cache.
    const attemptedAt = new Map<string, number>();
    // Endpoint's stay-away per target, honoured even by a watched trigger. Mirrors the park store so `held` can answer
    // without a round trip; the store is the authority across restarts.
    const blockedUntil = new Map<string, ParkedRead>();
    // Read in flight per target, so concurrent triggers share one round-trip; and how many each has begun (readDue).
    const inFlight = new SingleFlight<string, void>();
    const begun = new Map<string, number>();
    const { announce, onChange } = changeListeners(deps.logger);

    // Reads the parks from disk once per process, before the first sweep decides anything: a boot sweep that ran ahead
    // of them would ask the very account the provider is refusing.
    let seeded: Promise<void> | undefined;
    const seed = (): Promise<void> =>
        (seeded ??= deps.parks
            .read()
            .then((stored) => {
                for (const [account, parked] of Object.entries(stored)) {
                    blockedUntil.set(account, parked);
                }
            })
            .catch((error: unknown) => deps.logger.warn({ err: error }, "headroom: parked reads could not be loaded, this process will re-earn them")));

    const parkUntil = async (provider: AgentProvider, account: string, until: number): Promise<void> => {
        blockedUntil.set(account, { provider, until });
        await deps.parks.record(account, { provider, until });
    };

    const record = recorder(deps.store, deps.pace, announce);
    const wakes = parkWakes((target) => void refresh({ scope: { providers: [target.provider], account: target.key }, maxAgeMs: 0, watched: true }));

    const swept = sweptReadings(deps);
    // Any attempt that did not land a reading, whatever stopped it, stamped on the snapshot it failed to replace. One
    // path for every failure, known or not: a screen that dates readings by age reads this one fact instead of keeping
    // its own list of the ways a number can stop moving, which is the list that went stale each time a provider found a
    // new way to say no. Logged and announced when the reason changes, not on every retry.
    // One account flapping between two refusals (an organisation refusing OAuth, then the rate limit that answer earns)
    // changed reason on every retry and wrote both for days, 119 lines in a week: each reason is written once per outage
    // and the recovery once, and the account's background reads back off while they fail (retry/failure-backoff.ts).
    const failures = createFailureTracker({ backoff: FAILURE_BACKOFF });
    // Each account's reason as last announced: a screen hears the snapshot again when the reason changes, not per retry.
    const announcedReason = new Map<string, string>();
    const succeeded = (target: HeadroomTarget): void => {
        announcedReason.delete(target.key);
        const recovered = failures.succeeded(target.key);
        if (recovered !== undefined) {
            deps.logger.info(
                { account: target.key, provider: target.provider, after: recovered.state, repeated: recovered.repeated },
                "headroom: this account's plan limits can be read again",
            );
        }
    };
    const readFailed = async (target: HeadroomTarget, reason: string, parkedUntil?: number): Promise<void> => {
        const marked = await deps.store.markUnread(target.key, { since: Date.now(), reason });
        const verdict = failures.failed(target.key, reason);
        if (verdict.log) {
            deps.logger.warn(
                {
                    account: target.key,
                    provider: target.provider,
                    reason,
                    heldOffUntil: new Date(Math.max(parkedUntil ?? 0, verdict.retryAt ?? 0)).toISOString(),
                    lastReadAt: marked === undefined ? undefined : new Date(marked.measuredAt).toISOString(),
                },
                "headroom: this account's plan limits could not be re-read, its last reading stands until a read succeeds",
            );
        }
        if (marked !== undefined && announcedReason.get(target.key) !== reason) {
            announcedReason.set(target.key, reason);
            announce(target.provider, target.key, marked);
        }
    };

    const readOne = (target: HeadroomTarget, watched: boolean): Promise<void> =>
        inFlight.run(target.key, () =>
            (async (): Promise<void> => {
                begun.set(target.key, (begun.get(target.key) ?? 0) + 1);
                attemptedAt.set(target.key, Date.now());
                const reading = await target.read();
                if (reading.retryAfterMs !== undefined) {
                    const until = Date.now() + reading.retryAfterMs;
                    await parkUntil(target.provider, target.key, until);
                    // Said out loud, on the failed read's own line with when reads resume: a reading that silently stops
                    // moving is the one failure nobody can see from a screen.
                    await readFailed(target, reading.failure ?? "the provider is rate-limiting reads", until);
                    return;
                }
                if (reading.groups.length > 0 || reading.freeTier !== undefined || reading.unavailableModels !== undefined || (reading.disabledModels?.length ?? 0) > 0) {
                    succeeded(target);
                    await record(target.provider, target.key, await swept(target, reading, watched), { whole: target.whole === true, pressed: watched });
                    return;
                }
                await readFailed(target, reading.failure ?? "the provider gave no reading");
            })().catch(async (error: unknown) => {
                deps.logger.warn({ err: error, account: target.key }, "headroom: read failed, the next trigger retries");
                try {
                    await readFailed(target, "the read failed");
                } catch (markError) {
                    deps.logger.warn({ err: markError, account: target.key }, "headroom: could not mark the failed read on the snapshot");
                }
            }),
        );

    // The idle floor while armed (`start`), and whether the last listing held an account for it to read.
    let floor: { readonly idleMs: number; timer?: ReturnType<typeof setInterval> | undefined } | undefined;
    const keepFloor = (accounts: boolean): void => {
        if (floor === undefined) {
            return;
        }
        if (!accounts) {
            clearInterval(floor.timer);
            floor.timer = undefined;
            return;
        }
        const { idleMs } = floor;
        // allow(product-polling): providers publish no push for quota, and an account's allowance moves with use elsewhere (its owner's own machines); a long idle floor while an account is held, every event that changes a reading reads it at once, and a sweep skips an account read within `idleMs` or still backing off a failure.
        floor.timer ??= setInterval(() => void refresh({ maxAgeMs: idleMs }), idleMs);
        // Unref'd like the daemon's other loops: a background refresh must never hold the process open.
        floor.timer.unref();
    };

    const sweep = async (options: RefreshOptions): Promise<void> => {
        const maxAgeMs = options.maxAgeMs ?? FRESH_MS;
        let listedAll = true;
        const [targets, stored] = await Promise.all([
            // One source that cannot list its accounts must not starve the others; its numbers stop moving, so it says why.
            Promise.all(
                deps.sources.map((source) =>
                    source.targets().catch((error: Error) => {
                        listedAll = false;
                        deps.logger.warn({ err: error }, "headroom: a source could not list its accounts, their readings stand still");
                        return [];
                    }),
                ),
            ).then((lists) => lists.flat()),
            deps.store.read(),
            seed(),
        ]);
        // A source that could not list may hold accounts still: only a whole listing that found none lets the floor go.
        keepFloor(targets.length > 0 || !listedAll);
        const parkedUntil = (key: string): number => blockedUntil.get(key)?.until ?? 0;
        const lastAsked = (key: string): number => Math.max(stored[key]?.measuredAt ?? 0, attemptedAt.get(key) ?? 0);
        const { due, parked } = dueOf(targets, { ...options, maxAgeMs }, { now: Date.now(), parkedUntil, lastAsked, failureDue: (key) => failures.due(key) });
        // A press a park held off is owed the number once the park lifts, without pressing again.
        for (const target of options.watched === true ? parked : []) {
            wakes.arm(target, parkedUntil(target.key));
        }
        await readDue(due, { begun, inFlight, readOne, watched: options.watched === true });
    };

    // Never rejects: an account list must not fail because a quota read did. Seeds before racing the caller's deadline,
    // so `held` is answerable the moment any refresh returns — including the first one after a restart, which is
    // exactly when a caller is owed the park this process did not earn itself.
    const refresh = async (options: RefreshOptions = {}): Promise<void> => {
        await seed();
        const pending = sweep(options).catch((error: unknown) => deps.logger.warn({ err: error }, "headroom: sweep failed, the next trigger retries"));
        // Unref'd: a caller that stopped waiting must not hold the process open until the wait is up.
        return options.withinMs === undefined ? pending : within(pending, options.withinMs, undefined, { unref: true });
    };

    return {
        refresh,
        held: () => {
            const now = Date.now();
            return [...blockedUntil]
                .flatMap(([account, parked]) => (parked.until > now ? [{ provider: parked.provider, account, until: parked.until }] : []))
                .toSorted((left, right) => left.until - right.until);
        },
        parked: async (account) => {
            // Awaits the seed rather than the mirror alone: this is asked by a reader that may run before any sweep has.
            await seed();
            return (blockedUntil.get(account)?.until ?? 0) > Date.now();
        },
        park: (provider, account, forMs) => parkUntil(provider, account, Date.now() + forMs),
        record,
        clear: async (provider, account) => {
            attemptedAt.delete(account);
            failures.forget(account);
            announcedReason.delete(account);
            blockedUntil.delete(account);
            await Promise.all([deps.store.clear(account), deps.parks.clear(account)]);
            announce(provider, account, undefined);
        },
        contradict: async (provider, account, contradiction, takenBefore) => {
            const marked = await deps.store.contradict(account, contradiction, takenBefore);
            if (marked !== undefined) {
                announce(provider, account, marked);
            }
            return marked !== undefined;
        },
        read: deps.store.read,
        onChange,
        start: (idleMs = IDLE_MS) => {
            floor ??= { idleMs };
            void refresh();
            return () => {
                clearInterval(floor?.timer);
                floor = undefined;
            };
        },
    };
};
