import { timerDelay } from "@intentic/base/timer";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type ServiceFacts, stampedRefusal, type SwitchOffs } from "@intentic/sandbox-contract/models/plan-pools";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { opt } from "../opt.js";
import { type EntitlementHistory, memoryEntitlementHistory } from "./entitlement-history.js";
import {
    isAccountRefusal,
    isPlanRefusal,
    type LedgerRefusal,
    LedgerRefusalSchema,
    type PlanRefusal,
    refusalEnds,
    type RefusalReport,
    stillBelieved,
} from "./refusal-ends.js";
import { namedPeriod } from "./reset-sentences.js";

/* EVERY TIME A PROVIDER SAID NO, IN ONE LEDGER, at <historyRoot>/provider-refusals.json, outside the agent's reach.
   account-usage.ts holds polled headroom; this holds the moments a plan actually refused, which polling can't produce: a
   spent allowance (for the account and model it named, or the provider's fleet where it named no account), a refused
   sign-in, an account refused outright, a plan marked spent by hand, and a model the account's plan does not include.
   Written from the turn's own error path, settled by the turn that proves it over, and otherwise forgotten at the end it
   was filed with (refusal-ends.ts). Each is kept as the latest of its kind for the account and model it names.

   One ledger, because one refusal used to be filed three times: as the provider's last refusal (one per provider, last
   one wins, so a second account's refusal erased the first's, 2026-10-11), as a routed model's cooldown
   (model-cooldowns.json, which only the picker read, 2026-10-09), and as a Cursor account's run-out (observed-limits.json,
   which only the role ladder and the spawn listing read, 2026-10-13). Each copy had its own horizon and its own settle
   rule, and each reader judged by its own subset, so one surface greyed a model another spawned onto. Every verdict now
   reads this ledger whole (plan-pools.ts serviceStates), the daemon's and the editor's alike.

   A model the plan lacks was the last kind kept apart (model-refusals.json, until 2026-12-23), under its provider and
   model with no account: one account whose plan lacks a model hid it for every account of the provider for a day. Filed
   here it names its account, and it is read apart from the rest (`offPlan`), since it says nothing against the account. */

export const providerRefusalsDocument = defineDocument({
    root: "history",
    path: "provider-refusals.json",
    portability: "carry",
    schema: LedgerRefusalSchema,
    granularity: "record",
});

/** What an answered turn proves: on which account (none for a routed turn) and model, and when its request went out. */
export interface RefusalAnswer {
    readonly account: string | undefined;
    readonly model: string | undefined;
    // A refusal filed at or after this instant stands: that request was already in flight (an answer to it settled a
    // "try again at 1:53 PM" five seconds after it was filed, 2026-10-19). Undefined settles whatever stands.
    readonly askedAt?: number | undefined;
    // Another model's spent allowance this answer proves open too: every pool that model spends gates the answered one
    // (plan-pools.ts answerCovers). Codex meters every model from one allowance: a Luna turn going through proves Sol's.
    readonly covers?: ((model: string) => boolean) | undefined;
}

export interface ProviderRefusalStore {
    // Every refusal of an account or its allowance on file, by provider, each past its end omitted rather than served:
    // what every verdict on an account is judged against (serviceStates), and what the wire carries. Never one of a model
    // the plan lacks, which is `offPlan`'s.
    readonly onFile: () => Promise<Record<string, readonly ProviderRefusal[]>>;
    // The models this provider's plans were refused and are still believed not to include: what the catalog hides
    // (provider-registry.ts servedModels), and an account's off-plan verdict (serviceability.ts). Empty for nearly every
    // provider, so asking costs one file read.
    readonly offPlan: (provider: string) => Promise<readonly PlanRefusal[]>;
    // Files what a writer reports, with the end it is believed to worked out now (refusalEnds). Its instant is the
    // writer's, so a test can place it without faking the clock. Replaces the one of the same kind on file for the same
    // account and model.
    readonly record: (provider: string, refusal: RefusalReport) => Promise<void>;
    // Settles what an answered turn proves over (settledBy): content on the wire is the only evidence a refusal no poll
    // can re-check yields to.
    readonly settle: (provider: string, answer: RefusalAnswer) => Promise<void>;
    // Drops what `which` picks of a provider's refusals, whatever answered them: an account disconnected, a mark a
    // person took back, a seat a probe found restored. Answers whether anything was on file.
    readonly drop: (provider: string, which: (refusal: LedgerRefusal) => boolean) => Promise<boolean>;
    // Somebody asked whether what they see still holds (a re-measure pressed), often because a plan changed: every refusal
    // of a model the plan lacks filed by `before` is let go, whoever's, so the model it hid is offered at once rather than a
    // day on; one the plan still lacks is refused on its next turn and filed again. Answers each let go that still stood,
    // as `provider:model`, or `provider:account:model` where it named its account.
    readonly forgetOffPlan: (before: number) => Promise<readonly string[]>;
    // The provider's accounts switched off for their entitlement twice or more this week (entitlement-history.ts), still
    // counted once a turn on them has settled the refusal: what a pick ranks behind every steady account.
    readonly flapping: (provider: string) => Promise<ReadonlySet<string>>;
    // Each of the provider's accounts' switch-offs this week (entitlement-history.ts): the facts `flapping` is judged
    // from, which the refusals feed carries so a window ranks the accounts as a pick here does.
    readonly switchOffs: (provider: string) => Promise<SwitchOffs>;
    // Every provider's, for the one read that lists them all (agent.refusals); a provider with none is left out.
    readonly everySwitchOff: () => Promise<Readonly<Record<string, SwitchOffs>>>;
    // Fires on every change, with the provider's refusals and switch-offs as they now stand; what /events forwards, so
    // open windows judge by exactly what the daemon does within the same beat.
    // A model the plan lacks filed or let go fires it too, with the same refusals: the off-plan verdict moved.
    readonly onChange: (listener: (provider: string, refusals: readonly ProviderRefusal[], switchOffs: SwitchOffs) => void) => () => void;
}

// The scope a refusal is the latest of: its provider, kind, account and model. A provider's name never holds a colon,
// so the provider is the key's first field, whichever release wrote it (one keyed `provider` or `provider:account`
// reads as an entry like any other, and is re-keyed by the next write).
const scopeOf = (provider: string, refusal: LedgerRefusal): string => `${provider}:${refusal.kind}:${refusal.account ?? ""}:${refusal.model ?? ""}`;
const providerOf = (key: string): string => key.split(":", 1)[0] ?? key;

// The file as scopes, each holding its newest refusal: an older release's provider slot and its account copy of one
// refusal collapse into one entry. One filed in the future (a bench the boot step filed at its `until`, before
// 2026-10-21) reads as filed just before this ledger opened, whenever it really came: no request sent since preceded it,
// and filed days ahead, no answer could settle it (settledBy) until then.
const scoped = (stored: Stored, openedAt: number): Map<string, LedgerRefusal> => {
    const now = Date.now();
    const byScope = new Map<string, LedgerRefusal>();
    for (const [key, filed] of Object.entries(stored)) {
        const refusal = filed.at > now ? { ...filed, at: openedAt - 1 } : filed;
        const scope = scopeOf(providerOf(key), refusal);
        const held = byScope.get(scope);
        if (held === undefined || held.at < refusal.at) {
            byScope.set(scope, refusal);
        }
    }
    return byScope;
};

/*
 * Whether an answered turn proves this refusal over. Only a request sent after it was filed can. A refusal naming another
 * account is that account's, and still true. A refused credential or account is answered by any turn the account served;
 * a spent allowance only by a turn on the model it named or one whose pools cover it (a title job on a cheap model
 * proves nothing about the pool an expensive one spends, 2026-10-17), or by any turn where it named none. A model the
 * plan lacks is answered by a turn on that very model and no other: a pool it shares says nothing of the plan. An answer
 * whose model is unknown proves nothing about a model-scoped allowance, or a plan.
 */
const settledBy = (refusal: LedgerRefusal, answer: RefusalAnswer): boolean =>
    (answer.askedAt === undefined || refusal.at < answer.askedAt) &&
    (refusal.account === undefined || refusal.account === answer.account) &&
    provesOpen(refusal, answer);

// The model's half of settledBy: whether an answer on the account says anything of what this refusal is about.
const provesOpen = (refusal: LedgerRefusal, answer: RefusalAnswer): boolean => {
    if (refusal.kind === "plan") {
        return answer.model !== undefined && refusal.model === answer.model;
    }
    return (
        refusal.kind !== "limit" ||
        refusal.model === undefined ||
        (answer.model !== undefined && (refusal.model === answer.model || answer.covers?.(refusal.model) === true))
    );
};

// Every write to this file decides which account a picker skips: each change writes one line through `log`, recorded
// and settled. A settle that finds nothing, the case on nearly every answered turn, writes nothing.
export interface ProviderRefusalStoreOptions {
    readonly log?: (fields: Record<string, unknown>, message: string) => void;
    // A provider's accounts as the verdict reads them, for stamping a spent allowance with what their readings say of it
    // as it is filed (stampedRefusal): the reset of the pool it was refused in where it named no instant, the pool its
    // instant belongs to where it named one. Without it nothing is stamped: the first stands until a reading answers it,
    // and the second's pool is worked out on every judgement, as before 2026-11-19.
    readonly accountsOf?: (provider: string) => Promise<readonly ServiceFacts[]>;
    // Where each account's switch-offs are kept; in memory where none is given.
    readonly history?: EntitlementHistory;
}

const described = (refusal: LedgerRefusal): Record<string, unknown> => ({
    kind: refusal.kind,
    at: new Date(refusal.at).toISOString(),
    ...(refusal.until === undefined ? {} : { until: new Date(refusal.until).toISOString() }),
    ...(refusal.account === undefined ? {} : { account: refusal.account }),
    ...(refusal.model === undefined ? {} : { model: refusal.model }),
    ...(refusal.resetsAt === undefined ? {} : { resetsAt: new Date(refusal.resetsAt * 1000).toISOString() }),
    ...(refusal.poolResetsAt === undefined ? {} : { poolResetsAt: new Date(refusal.poolResetsAt * 1000).toISOString() }),
    ...opt("poolPeriodSeconds", refusal.poolPeriodSeconds),
    ...opt("pool", refusal.pool),
    ...opt("poolUnpublished", refusal.poolUnpublished),
    ...(refusal.byHand === true ? { byHand: true } : {}),
});

// What a line calls a refusal: its provider, its kind (with the model, where that is what was refused) and its account.
const titled = (provider: string, refusal: LedgerRefusal): string =>
    `${provider} ${refusal.kind}${isPlanRefusal(refusal) ? ` on ${refusal.model}` : ""}${refusal.account === undefined ? "" : ` for ${refusal.account}`}`;

type Stored = Record<string, LedgerRefusal>;

// What the ledger is kept in: its file, or a record in memory for a caller with nothing to persist to.
interface LedgerBacking {
    readonly read: () => Promise<Stored>;
    readonly update: (change: (current: Stored) => Stored) => Promise<Stored>;
}

export const fileProviderRefusalStore = (path: string, options: ProviderRefusalStoreOptions = {}): ProviderRefusalStore =>
    refusalStoreOver(openDocument(providerRefusalsDocument, path, { fallback: (): Stored => ({}) }), options);

/**
 * The same ledger over a record in memory, seeded with what each provider has on file: a test harness, the demo daemon.
 * A seed that says no end is given the one it would have been filed with.
 */
export const memoryProviderRefusalStore = (
    seed: Readonly<Record<string, readonly LedgerRefusal[]>> = {},
    options: ProviderRefusalStoreOptions = {},
): ProviderRefusalStore => {
    let held: Stored = Object.fromEntries(
        Object.entries(seed).flatMap(([provider, filed]) =>
            filed.map((refusal) => [scopeOf(provider, refusal), { ...refusal, until: refusal.until ?? refusalEnds(provider, refusal) }]),
        ),
    );
    return refusalStoreOver(
        {
            read: async () => held,
            update: async (change) => {
                held = change(held);
                return held;
            },
        },
        options,
    );
};

// A spent allowance filed with what the readings say of it now and will not say once its pool has moved on
// (plan-pools.ts stampedRefusal). Naming no instant, the reset of the pool it was refused in, read while the readings
// still show that pool open: past its reset a reading lapses it and another binds, so the instant is never read back
// later; the verdict ends the refusal there (refusalVerdict), in the daemon and every open window at once, rather than
// when the next reading lands. Naming its instant, the pool that instant is the reset of (`pool`), or none the reading
// published (`poolUnpublished`), resolved here once instead of on every judgement from whatever reading each held
// (2026-11-19; a Codex refusal on one model held every model for four days, 2026-11-14).
const stamped = async (accountsOf: ProviderRefusalStoreOptions["accountsOf"], provider: string, refusal: LedgerRefusal): Promise<LedgerRefusal> => {
    if (accountsOf === undefined || !isAccountRefusal(refusal) || refusal.kind !== "limit") {
        return refusal;
    }
    // allow(silent-catch): accounts that cannot be read file the refusal unstamped, judged on the readings as it stands
    return stampedRefusal(refusal, await accountsOf(provider).catch((): readonly ServiceFacts[] => []));
};

// What a writer reported as the ledger keeps it: an account or model it said it does not know left off, and the end the
// refusal is believed to written on it, now and never again.
const entryOf = (provider: string, { account, model, ...said }: RefusalReport): LedgerRefusal => {
    // The pool its words name, for one that gives no time: what a later reading has to measure to answer it.
    const period = said.kind === "limit" && said.resetsAt === undefined ? namedPeriod(said.message) : undefined;
    const entry = { ...said, ...opt("account", account), ...opt("model", model), ...opt("poolPeriodSeconds", period) };
    return { ...entry, until: refusalEnds(provider, entry) };
};

// A settle heard while a refusal was being stamped, and when.
interface HeardSettle {
    readonly provider: string;
    readonly answer: RefusalAnswer;
    readonly at: number;
}

// The ledger with a refusal filed in its scope, or undefined where it is not to be: a newer one of the scope is on file
// already (each stamp waits on its own read of the accounts, so a later refusal can land first), or a turn answered
// while it was being stamped proves it over, as that settle found nothing on file to settle yet (2026-10-21).
const filedIn = (scopes: Map<string, LedgerRefusal>, provider: string, refusal: LedgerRefusal, heard: readonly HeardSettle[]): Stored | undefined => {
    const scope = scopeOf(provider, refusal);
    const held = scopes.get(scope);
    const answered = heard.some((said) => said.provider === provider && refusal.at < said.at && settledBy(refusal, said.answer));
    return (held !== undefined && held.at > refusal.at) || answered ? undefined : { ...Object.fromEntries(scopes), [scope]: refusal };
};

// The account a refusal switches off (entitlement-history.ts): an entitlement refusal naming an account no entitlement
// refusal of the provider's stood over when it was filed, whatever model either named. One filed while another stands
// (the next turn refused, a probe re-testing the seat) is the same switch-off; one naming no account switches off none.
const switchedOff = (scopes: Map<string, LedgerRefusal>, provider: string, refusal: LedgerRefusal): string | undefined => {
    const { account } = refusal;
    if (refusal.kind !== "entitlement" || account === undefined) {
        return undefined;
    }
    const now = Date.now();
    const standing = [...scopes].some(
        ([scope, held]) => providerOf(scope) === provider && held.kind === "entitlement" && held.account === account && stillBelieved(held, now),
    );
    return standing ? undefined : account;
};

// What filing one refusal did: whether it went on file, and the account it switched off where it did.
interface Filing {
    readonly filed: boolean;
    readonly off: string | undefined;
}

// Files a stamped refusal onto the ledger, judging the switch-off against the very ledger it lands in.
const filedOnto = async (
    file: LedgerBacking,
    openedAt: number,
    { provider, refusal, heard }: { readonly provider: string; readonly refusal: LedgerRefusal; readonly heard: readonly HeardSettle[] },
): Promise<Filing> => {
    let outcome: Filing = { filed: false, off: undefined };
    await file.update((current) => {
        const scopes = scoped(current, openedAt);
        const next = filedIn(scopes, provider, refusal, heard);
        outcome = { filed: next !== undefined, off: next === undefined ? undefined : switchedOff(scopes, provider, refusal) };
        return next ?? current;
    });
    return outcome;
};

// When each refusal on file ends, by its provider. One that says no end is over already (stillBelieved).
const endsOf = (scopes: Map<string, LedgerRefusal>): { readonly provider: string; readonly ends: number }[] =>
    [...scopes].flatMap(([scope, { until }]) => (until === undefined ? [] : [{ provider: providerOf(scope), ends: until }]));

/*
 * Tells `announce` each provider whose refusal passes its end, at that instant. Forgotten on read, it would otherwise
 * go unheard: nothing re-judged capacity then, and every open window kept the list last pushed to it (2026-10-21; the sweep
 * that announced Cursor's went with the ledger it swept). Answers what (re)arms it after a change; armed while `listening`.
 */
const horizonWatch = (
    read: () => Promise<Map<string, LedgerRefusal>>,
    announce: (provider: string) => Promise<void>,
    listening: () => boolean,
    log: NonNullable<ProviderRefusalStoreOptions["log"]>,
): (() => Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let swept = Date.now();
    let armed = Promise.resolve();
    // One step at a time, so an older read never sets the timer over a newer one. allow(silent-catch): a ledger that
    // cannot be read now is read again at its next change, and the line says so meanwhile.
    const serially = (step: () => Promise<void>): Promise<void> =>
        (armed = armed.then(step).catch((error) => log({ err: error }, "provider refusal: horizon watch failed")));
    const armNow = async (): Promise<void> => {
        const next = Math.min(...endsOf(await read()).flatMap(({ ends }) => (ends > swept ? [ends] : [])));
        clearTimeout(timer);
        timer = listening() && Number.isFinite(next) ? setTimeout(() => void serially(sweep), timerDelay(next)).unref() : undefined;
    };
    const sweep = async (): Promise<void> => {
        const now = Date.now();
        const passed = new Set(endsOf(await read()).flatMap(({ provider, ends }) => (ends > swept && ends <= now ? [provider] : [])));
        swept = now;
        await Promise.all([...passed].map(announce));
        await armNow();
    };
    return () => serially(armNow);
};

// Every refusal still believed at `now` that `kept` picks, by provider: what is served as on file.
const standingByProvider = <R extends LedgerRefusal>(filed: ReadonlyMap<string, LedgerRefusal>, now: number, kept: (refusal: LedgerRefusal) => refusal is R) => {
    const byProvider: Record<string, R[]> = {};
    for (const [scope, refusal] of filed) {
        if (stillBelieved(refusal, now) && kept(refusal)) {
            (byProvider[providerOf(scope)] ??= []).push(refusal);
        }
    }
    return byProvider;
};

// allow(silent-catch): unreadable switch-offs cost a window the ranking they feed, as they cost the daemon's pick.
const switchOffsOr = (history: EntitlementHistory, provider: string): Promise<SwitchOffs> => history.switchOffs(provider).catch((): SwitchOffs => ({}));
// allow(silent-catch): as switchOffsOr, for every provider at once.
const everySwitchOffOr = (history: EntitlementHistory): Promise<Readonly<Record<string, SwitchOffs>>> => history.everySwitchOff().catch(() => ({}));

// An entry taken off the ledger, and whose it was.
interface Removed {
    readonly provider: string;
    readonly refusal: LedgerRefusal;
}

// What a press answers of a model it let go: `provider:model`, or `provider:account:model` where the refusal named one.
const lackedName = (provider: string, { account, model }: PlanRefusal): string => [provider, ...(account === undefined ? [] : [account]), model].join(":");

const refusalStoreOver = (file: LedgerBacking, options: ProviderRefusalStoreOptions = {}): ProviderRefusalStore => {
    const log = options.log ?? (() => undefined);
    const openedAt = Date.now();
    const read = async (): Promise<Map<string, LedgerRefusal>> => scoped(await file.read(), openedAt);

    const listeners = new Set<(provider: string, refusals: readonly ProviderRefusal[], switchOffs: SwitchOffs) => void>();
    const history = options.history ?? memoryEntitlementHistory();
    const onFile = async (): Promise<Record<string, readonly ProviderRefusal[]>> => standingByProvider(await read(), Date.now(), isAccountRefusal);
    const announce = async (provider: string): Promise<void> => {
        const [filed, offs] = await Promise.all([onFile(), switchOffsOr(history, provider)]);
        for (const listener of listeners) {
            listener(provider, filed[provider] ?? [], offs);
        }
    };
    const rearm = horizonWatch(read, announce, () => listeners.size > 0, log);
    // Removes the entries `drops` picks, answering what went; the file is re-keyed by scope as it is written.
    const remove = async (drops: (provider: string, refusal: LedgerRefusal) => boolean): Promise<readonly Removed[]> => {
        const removed: Removed[] = [];
        await file.update((current) => {
            const kept = [...scoped(current, openedAt)].filter(([scope, refusal]) => {
                const provider = providerOf(scope);
                const drop = drops(provider, refusal);
                if (drop) {
                    removed.push({ provider, refusal });
                }
                return !drop;
            });
            return removed.length === 0 ? current : Object.fromEntries(kept);
        });
        if (removed.length > 0) {
            await Promise.all([...new Set(removed.map(({ provider }) => provider))].map(announce));
            await rearm();
        }
        return removed;
    };
    // The settles heard while each refusal is being stamped.
    const filing = new Set<HeardSettle[]>();
    // allow(silent-catch): a switch-off that cannot be noted costs only the ranking it would feed, and the line says so.
    const noteSwitchOff = (provider: string, account: string, at: number): Promise<void> =>
        history.switchedOff(provider, account, at).catch((error) => log({ err: error, provider, account }, "provider refusal: the switch-off could not be noted"));

    return {
        onFile,
        offPlan: async (provider) => standingByProvider(await read(), Date.now(), isPlanRefusal)[provider] ?? [],
        record: async (provider, report) => {
            const heard: HeardSettle[] = [];
            filing.add(heard);
            let refusal = entryOf(provider, report);
            let outcome: Filing = { filed: false, off: undefined };
            try {
                refusal = await stamped(options.accountsOf, provider, refusal);
                outcome = await filedOnto(file, openedAt, { provider, refusal, heard });
            } finally {
                filing.delete(heard);
            }
            const what = titled(provider, refusal);
            log({ provider, ...described(refusal), said: refusal.message }, outcome.filed ? `provider refusal: recorded ${what}` : `provider refusal: not filed ${what}, newer on file or answered since`);
            if (outcome.off !== undefined) {
                await noteSwitchOff(provider, outcome.off, refusal.at);
            }
            if (outcome.filed) {
                await announce(provider);
                await rearm();
            }
        },
        settle: async (provider, answer) => {
            for (const heard of filing) {
                heard.push({ provider, answer, at: Date.now() });
            }
            for (const { refusal: settled } of await remove((owner, refusal) => owner === provider && settledBy(refusal, answer))) {
                log(
                    { provider, ...described(settled), ...(answer.account === undefined ? {} : { settledBy: answer.account }) },
                    `provider refusal: settled ${titled(provider, settled)} (${answer.account ?? "a turn"} served)`,
                );
            }
        },
        drop: async (provider, which) => {
            const dropped = await remove((owner, refusal) => owner === provider && which(refusal));
            for (const { refusal } of dropped) {
                log({ provider, ...described(refusal) }, `provider refusal: dropped ${titled(provider, refusal)}`);
            }
            return dropped.length > 0;
        },
        forgetOffPlan: async (before) => {
            const now = Date.now();
            const gone = await remove((_provider, refusal) => refusal.kind === "plan" && refusal.at <= before);
            return gone.flatMap(({ provider, refusal }) => (isPlanRefusal(refusal) && stillBelieved(refusal, now) ? [lackedName(provider, refusal)] : []));
        },
        flapping: (provider) => history.flapping(provider),
        switchOffs: (provider) => switchOffsOr(history, provider),
        everySwitchOff: () => everySwitchOffOr(history),
        onChange: (listener) => {
            listeners.add(listener);
            void rearm();
            return () => listeners.delete(listener);
        },
    };
};
