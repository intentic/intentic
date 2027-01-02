import type { AccountState, ProviderRefusal, TranslatorAccount, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { KeyedProviderSchema } from "@intentic/sandbox-contract/schemas/providers/provider-subscriptions";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import {
    type FleetCapacity,
    fleetOf,
    type ModelRef,
    reopensAtOf,
    type ServiceFacts,
    serviceStates,
} from "@intentic/sandbox-contract/models/plan-pools";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Services } from "../../composition.js";
import { accountStateLogFor } from "./state-log.js";
import { opt } from "../../opt.js";

// "Can this account serve a turn, and what can this provider's accounts serve together?", answered in one place. The rule
// itself is the contract's (`serviceStates`, `fleetOf` in models/plan-pools.ts), which the editor runs too; this module
// feeds it every fact the daemon holds, for every provider the same way: the accounts as their own door or the translator
// lists them (revoke marks, seat refusals, benches, plan-limit readings), and every refusal on file. Every picker, gate,
// listing and booking in the daemon asks here and nowhere else; which account a turn runs on is then decided over these
// verdicts in one place too (agent/providers/accounts/placement.ts).

// `logger`, where given, records each change of an account's verdict (state-log.ts); the daemon's callers pass the whole
// services, which carry it.
export type ServiceabilityDeps = Pick<Services, "accountUsage" | "claudeSeats" | "claudeStore" | "cliProxy" | "providerAccounts" | "providerRefusals"> &
    Partial<Pick<Services, "logger">>;

const routed = (provider: AgentProvider): provider is keyof TranslatorAccounts => (KeyedProviderSchema.options as readonly string[]).includes(provider);
const native = (provider: AgentProvider): provider is NativeProvider => (NATIVE_PROVIDERS as readonly string[]).includes(provider);

const nativeFacts = (account: OauthAccount): ServiceFacts => ({
    account: account.id,
    needsReauth: account.needsReauth,
    detail: account.detail,
    seatRefusal: account.seatRefusal,
    freeTier: account.freeTier,
    models: account.models,
    usage: account.usage,
    label: account.label,
});

/* THE MODELS EACH ACCOUNT'S PLAN WAS REFUSED, by account, off the refusal ledger (provider-refusals.ts offPlan). Part of the
   account's facts, so it is blocked for that model alone and an unnamed turn on the model goes to another account: since
   2026-12-23 such a refusal no longer hides the model from every account, and the one refused would otherwise be picked
   again for its room and refused again. A refusal naming no account is left to the catalog (provider-registry.ts), since
   nothing says whose plan it was. A ledger that cannot be read costs the verdict only this. */
const refusedModelsOf = async (deps: ServiceabilityDeps, provider: AgentProvider): Promise<ReadonlyMap<string, readonly string[]>> => {
    const byAccount = new Map<string, readonly string[]>();
    try {
        for (const { account, model } of await deps.providerRefusals.offPlan(provider)) {
            if (account !== undefined) {
                byAccount.set(account, [...(byAccount.get(account) ?? []), model]);
            }
        }
    } catch (error) {
        deps.logger?.warn({ err: error, provider }, "serviceability: the models each plan was refused could not be read, judging without them");
    }
    return byAccount;
};

const routedFacts = (account: TranslatorAccount): ServiceFacts => ({
    account: account.name,
    label: account.label,
    usage: account.usage,
    cooling: account.cooling,
    cooldowns: account.cooldowns,
    models: account.models,
});

/**
 * Every connected account of a provider as the rule reads it, in the provider's own order: Claude's from its own store
 * with their seat marks joined in (the store's rows carry none, which is how the limit move once landed on a seatless
 * account); any other's from both places they live, its own door (Cursor, Devin, the minted providers, Grok's own key)
 * and the translator's auth files, bench included (every routed subscription). A door's row carries no reading where
 * the plan publishes none. Each with the models its plan was refused (refusedModelsOf). Empty for a provider with none.
 */
export const accountFactsOf = async (deps: ServiceabilityDeps, provider: AgentProvider): Promise<readonly ServiceFacts[]> => {
    const [facts, refused] = await Promise.all([connectedFacts(deps, provider), refusedModelsOf(deps, provider)]);
    return refused.size === 0 ? facts : facts.map((entry) => ({ ...entry, ...opt("refusedModels", refused.get(entry.account)) }));
};

const connectedFacts = async (deps: ServiceabilityDeps, provider: AgentProvider): Promise<readonly ServiceFacts[]> => {
    if (provider === "claude") {
        const [accounts, seats, usage] = await Promise.all([deps.claudeStore.list(), deps.claudeSeats.read(), deps.accountUsage.read()]);
        return accounts.map((account) => ({ ...nativeFacts(account), seatRefusal: seats[account.id]?.reason, usage: usage[account.id] }));
    }
    const [door, translator] = await Promise.all([
        native(provider) ? deps.providerAccounts(provider) : [],
        routed(provider) ? deps.cliProxy.accounts().then((accounts) => accounts[provider]) : [],
    ]);
    return [...door.map(nativeFacts), ...translator.map(routedFacts)];
};

// Every account's facts and its verdict, judged together; each change of a verdict is logged where a logger is given.
const judged = async (
    deps: ServiceabilityDeps,
    provider: AgentProvider,
    model: ModelRef | undefined,
    now: number = Date.now(),
): Promise<{ readonly facts: readonly ServiceFacts[]; readonly states: ReadonlyMap<string, AccountState> }> => {
    // The store's read first: a read that throws before it returns a promise then leaves no fact-gathering running
    // with nobody to hear it fail.
    const [refusals, facts] = await Promise.all([deps.providerRefusals.onFile(), accountFactsOf(deps, provider)]);
    const states = serviceStates(facts, refusals[provider], model, now);
    if (deps.logger !== undefined) {
        accountStateLogFor(deps.logger).note(provider, facts, states, refusals[provider] ?? [], model);
    }
    return { facts, states };
};

// The provider's accounts its organisation keeps switching off (entitlement-history.ts), which every pick ranks behind
// the steady ones of their tier (preferredAccount). Beside the verdict, not in it: an account that serves is ready
// however often it was refused. A history that cannot be read costs the pick that ranking, never the pick.
const flappingOf = async (deps: ServiceabilityDeps, provider: AgentProvider): Promise<ReadonlySet<string>> => {
    try {
        return await deps.providerRefusals.flapping(provider);
    } catch (error) {
        deps.logger?.warn({ err: error, provider }, "serviceability: the entitlement history could not be read, picking without it");
        return new Set();
    }
};

/** One account as a pick reads it: its verdict, and `flapping` where its organisation keeps switching it off. */
export interface Serviceability {
    readonly id: string;
    readonly state: AccountState;
    readonly flapping?: true;
}

// Every account's facts with its verdict and its flapping mark, in the provider's own order.
const rows = async (deps: ServiceabilityDeps, provider: AgentProvider, model: ModelRef | undefined, now: number = Date.now()) => {
    const [{ facts, states }, flapping] = await Promise.all([judged(deps, provider, model, now), flappingOf(deps, provider)]);
    return facts.map((entry) => {
        const row: Serviceability = {
            id: entry.account,
            state: states.get(entry.account) ?? { kind: "unknown" },
            ...opt("flapping", flapping.has(entry.account) ? true : undefined),
        };
        return { entry, row };
    });
};

/**
 * Every account of a provider with its verdict, in the provider's own order. `model` scopes the plan-limit half to the pools
 * it spends; `now` is the instant judged at, the caller's own where it holds one (a pass tending what was due then).
 */
export const serviceabilities = async (deps: ServiceabilityDeps, provider: AgentProvider, model?: ModelRef, now: number = Date.now()): Promise<readonly Serviceability[]> =>
    (await rows(deps, provider, model, now)).map(({ row }) => row);

/** One account as a placement reads it: its verdict and flapping mark, its own name, and the facts both were judged from. */
export interface JudgedAccount extends Serviceability {
    readonly label: string;
    readonly facts: ServiceFacts;
}

/**
 * As `serviceabilities`, with each account's own name and facts beside its verdict: what a pick reads that names the
 * accounts in a sentence, or that projects their readings (the fan-out planner, agent/run/spend/budget-planner.ts).
 */
export const judgedAccounts = async (deps: ServiceabilityDeps, provider: AgentProvider, model?: ModelRef): Promise<readonly JudgedAccount[]> =>
    (await rows(deps, provider, model)).map(({ entry, row }) => ({ ...row, label: entry.label ?? entry.account, facts: entry }));

/* A LISTING THAT ASKS ABOUT EVERY MODEL OF A CATALOG (the spawn listing, the Auto offer) reads the provider's accounts and
   refusals once and judges each model on that one reading, every account judged together whatever subset it asks about:
   a refusal naming no account is answered by any of them, so a subset judged alone reads it differently (refusal-
   verdict.ts verdictOn). Before 2026-11-19 both ran the rule on the facts themselves, and the Auto offer judged a
   member's accounts apart from the rest. No verdict lines are written and no flapping is read: a catalog is judged a
   model at a time on every page that lists it, and neither listing ranks accounts. An unreadable refusal file leaves the
   readings to speak alone, as before one was ever written; unreadable accounts throw, for the caller to leave the
   provider out. */

/** One provider's accounts, read once, judged on any model. */
export interface AccountsJudge {
    // Every connected account as the rule reads it, in the provider's own order.
    readonly facts: readonly ServiceFacts[];
    // Each account's verdict on one model, its name and facts beside it, in the provider's own order.
    readonly accounts: (model: ModelRef | undefined) => readonly JudgedAccount[];
    // What the accounts `among` admits (every one where absent) can serve of one model together (fleetOf).
    readonly capacity: (model: ModelRef | undefined, among?: (account: string) => boolean) => FleetCapacity;
}

export const accountsJudge = async (deps: ServiceabilityDeps, provider: AgentProvider, now: number = Date.now()): Promise<AccountsJudge> => {
    const [onFile, facts] = await Promise.all([
        deps.providerRefusals.onFile().catch((error: Error): Readonly<Record<string, readonly ProviderRefusal[]>> => {
            deps.logger?.warn({ err: error, provider }, "serviceability: the refusals on file could not be read, judging the listing by the readings alone");
            return {};
        }),
        accountFactsOf(deps, provider),
    ]);
    // Each model judged once, however many of the listing's questions ask about it.
    const judgedFor = new Map<string, ReadonlyMap<string, AccountState>>();
    const states = (model: ModelRef | undefined): ReadonlyMap<string, AccountState> => {
        const key = model === undefined ? "" : `${model.id}\u0000${model.label ?? ""}`;
        const kept = judgedFor.get(key) ?? serviceStates(facts, onFile[provider], model, now);
        judgedFor.set(key, kept);
        return kept;
    };
    return {
        facts,
        accounts: (model) => {
            const verdicts = states(model);
            return facts.map((entry) => ({ id: entry.account, state: verdicts.get(entry.account) ?? { kind: "unknown" }, label: entry.label ?? entry.account, facts: entry }));
        },
        capacity: (model, among) =>
            fleetOf(
                facts.filter((entry) => among?.(entry.account) ?? true),
                states(model),
            ),
    };
};

/** One account's verdict; `unknown` for an account the provider does not hold. */
export const serviceability = async (deps: ServiceabilityDeps, provider: AgentProvider, account: string, model?: ModelRef, now: number = Date.now()): Promise<AccountState> =>
    (await serviceabilities(deps, provider, model, now)).find((entry) => entry.id === account)?.state ?? { kind: "unknown" };

/**
 * What a provider's accounts can serve of one model together: what every gate, listing and offer reads (fleetOf). `among`
 * narrows it to some of them after judging them all, as AccountsJudge's does (a setup entry naming its account).
 */
export const fleetCapacityOf = async (
    deps: ServiceabilityDeps,
    provider: AgentProvider,
    model: ModelRef | undefined,
    now: number = Date.now(),
    among?: (account: string) => boolean,
): Promise<FleetCapacity> => {
    const { facts, states } = await judged(deps, provider, model, now);
    return fleetOf(
        facts.filter((entry) => among?.(entry.account) ?? true),
        states,
    );
};

/* WOULD A TURN ON THIS ACCOUNT BE REFUSED FOR A SPENT ALLOWANCE, AND UNTIL WHEN? Asked by everything that sends or books
   a turn nobody pressed: the allowance gate on a person's released words (allowance-gate.ts), a pick that re-points a
   held turn (switch-account.ts), and the resume pass before it fires a hold (turn-resume.ts). Each used to read it its
   own way, and they disagreed: the pick read the polled reading alone, where every Claude pool is rounded and so never
   proven spent, and re-booked a held turn for now onto an account the records had called spent for an hour, while the
   composer counted down to its real reopen (2026-10-19). Read straight off the account's verdict, so the wall and the
   account rows cannot name different instants. */

/**
 * What stands between one account and a turn on one model when the allowance is the obstacle: its reopening (epoch s),
 * `{}` where it is spent with no instant named. Undefined while it can serve, while nothing has measured it, and where a
 * credential is in the way rather than an allowance (a revoked sign-in, a lost seat, a bench no wait lifts), since a wait
 * answers none of those. Judged at `now`, the caller's own instant.
 */
export interface AllowanceWall {
    readonly reopensAt?: number;
}

export const allowanceWall = async (
    deps: ServiceabilityDeps,
    provider: AgentProvider,
    account: string,
    model?: ModelRef,
    now: number = Date.now(),
): Promise<AllowanceWall | undefined> => {
    const state = (await judged(deps, provider, model, now)).states.get(account);
    if (state === undefined || !(state.kind === "spent" || (state.kind === "blocked" && state.fix === "wait"))) {
        return undefined;
    }
    const reopensAt = reopensAtOf(state);
    return reopensAt === undefined ? {} : { reopensAt };
};
