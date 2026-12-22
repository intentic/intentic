import { sandboxValue } from "@intentic/extension-api";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountState, AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    capacityValidUntil,
    type ModelRef,
    type ServiceJudge,
    serviceJudge,
    serviceStates,
    standingOver,
    usageAt,
} from "@intentic/sandbox-contract/models/plan-pools";
import { clockOffset, sandboxNow } from "../../agent-status/sandboxClock";
import { providerAccounts, providerRefusals, translatorAccounts, usageByAccount } from "../providerAccounts";
import { type AccountFacts, capacityOf, providerFacts, refusalsOf, withRow } from "./doorFacts";

/* ONE JUDGEMENT OF A PROVIDER FOR ALL ITS ROWS AND ALL ITS MODELS. A verdict on one account judges the account's whole
   provider, since a refusal naming no account is answered by any of them, so a list of N accounts asked one by one judged
   the provider N times over: 30 accounts took 26 ms a call, the chat's capacity rail made three calls whenever any
   reading moved, and the garbage they left was most of what an idle window allocated (2026-11-21). That was mended for
   the rail alone; the model picker, the settings hub's badge and the composer went on asking one by one, and with 20
   accounts opening the picker froze the page for a quarter of a second on every page (2026-12-22), so the door itself
   keeps the judgement now (judgementOf). A row whose account the provider's facts list once, exactly as the row's own
   facts (doorFacts.ts factsOf) hold it, changes nothing the judgement reads, so it reads that one. Any other row (an
   account connected a moment ago that no capacity has judged yet, or a caller's accounts that are not the stores') is
   judged alone, as before. */
export interface ProviderJudgement {
    readonly facts: readonly AccountFacts[];
    /** Every account's verdict for a model, or with none named, as accountState reaches it; worked out once for each. */
    readonly statesFor: (model?: ModelRef) => ReadonlyMap<string, AccountState>;
    /** The refusals standing over each account, as liveUsage lays them on its reading. */
    readonly standing: ServiceJudge[`standing`];
}

const judgeProvider = (provider: AgentProvider, now: number): ProviderJudgement => {
    const facts = providerFacts(provider);
    const { statesFor, standing } = serviceJudge(facts, refusalsOf(provider), sandboxNow(now));
    const judged = new Map<string, ReadonlyMap<string, AccountState>>();
    return {
        facts,
        standing,
        statesFor: (model) => {
            // The label is part of the verdict's words (plan-pools.ts offPlanState), so it is part of what was asked.
            const key = model === undefined ? `` : JSON.stringify(model);
            const known = judged.get(key) ?? statesFor(model);
            judged.set(key, known);
            return known;
        },
    };
};

/** Each provider judged once, on first asking, at `now` (this browser's clock): for one pass over many rows. */
export const judgementsAt = (now: number): ((provider: AgentProvider) => ProviderJudgement) => {
    const judged = new Map<AgentProvider, ProviderJudgement>();
    return (provider) => {
        const known = judged.get(provider) ?? judgeProvider(provider, now);
        judged.set(provider, known);
        return known;
    };
};

// Everything a judgement is read from. Each is replaced whole when it changes (providerAccounts.ts), so the same objects
// are the same facts; read through their refs, so a computed that is answered from a kept judgement still depends on them.
const sourcesOf = (provider: AgentProvider): readonly unknown[] => [
    capacityOf(provider),
    providerAccounts.value[provider],
    translatorAccounts.value[provider as keyof typeof translatorAccounts.value],
    providerRefusals.value[provider],
    usageByAccount.value,
    clockOffset.value,
];

interface KeptJudgement {
    readonly sources: readonly unknown[];
    // The sandbox's clock when it was reached, and the first instant after it at which the clock alone would change it.
    readonly at: number;
    readonly until: number;
    readonly judgement: ProviderJudgement;
}

const kept = sandboxValue(() => new Map<AgentProvider, KeptJudgement>());

/**
 * The provider's judgement at `now` (this browser's clock): the one already reached, for as long as nothing it was read
 * from has changed and the clock alone changes nothing in it (the instants the daemon judges again at, plan-pools.ts).
 */
export const judgementOf = (provider: AgentProvider, now: number): ProviderJudgement => {
    const sources = sourcesOf(provider);
    const at = sandboxNow(now);
    const known = kept.value.get(provider);
    if (known !== undefined && at >= known.at && at < known.until && known.sources.every((source, index) => source === sources[index])) {
        return known.judgement;
    }
    const judgement = judgeProvider(provider, now);
    const until = capacityValidUntil(judgement.facts, judgement.statesFor(), refusalsOf(provider), undefined, at) ?? Number.POSITIVE_INFINITY;
    kept.value.set(provider, { sources, at, until, judgement });
    return judgement;
};

// Field by field; a key one side lacks reads as undefined, as the rule reads it.
const sameFacts = (left: AccountFacts, right: AccountFacts): boolean =>
    // SAFETY: every key compared is one of the two AccountFacts' own; one only a side holds reads as undefined there.
    [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => left[key as keyof AccountFacts] === right[key as keyof AccountFacts]);

/** Whether the judgement already holds this account exactly as `held` (factsOf), so judging it alone would change nothing. */
export const heldAlike = (judgement: ProviderJudgement, held: AccountFacts): boolean => {
    const listed = judgement.facts.filter((entry) => entry.account === held.account);
    return listed.length === 1 && listed[0] !== undefined && sameFacts(listed[0], held);
};

/** One account's verdict, held as these facts: the provider's own judgement where it holds it alike, else judged with them. */
export const stateHolding = (provider: AgentProvider, held: AccountFacts, model: ModelRef | undefined, now: number): AccountState => {
    const judgement = judgementOf(provider, now);
    const states = heldAlike(judgement, held)
        ? judgement.statesFor(model)
        : serviceStates(withRow(judgement.facts, held.account, held), refusalsOf(provider), model, sandboxNow(now));
    return states.get(held.account) ?? { kind: `unknown` };
};

/** The refusals standing over one account at a reading of it: the provider's own judgement where it holds that reading. */
export const standingOn = (
    provider: AgentProvider,
    account: string,
    held: AccountUsage | undefined,
    now: number,
): ReturnType<ServiceJudge[`standing`]> => {
    const judgement = judgementOf(provider, now);
    const listed = judgement.facts.filter((facts) => facts.account === account);
    if (listed.length === 1 && listed[0]?.usage === held) {
        return judgement.standing(account);
    }
    const at = sandboxNow(now);
    return standingOver(withRow(judgement.facts, account, { usage: usageAt(held, at) }), refusalsOf(provider), at)(account);
};
