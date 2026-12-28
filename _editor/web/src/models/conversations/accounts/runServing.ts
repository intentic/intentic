import { accountServesLoop } from "@intentic/sandbox-contract/models/agent-catalog";
import { offPlanVerdict, preferredAccount, reopensAtOf } from "@intentic/sandbox-contract/models/plan-pools";
import { type AgentHarness, AgentHarnessSchema, type AgentLoop, type AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { subscriptionProviderOn } from "../../providers/access";
import { offeredLoops, selectedLoop } from "../../providers/offeredLoops";
import { mayRunOn } from "../../providers/aiReach";
import { providerAccounts, translatorAccounts } from "../../providers/providerAccounts";
import { accountFacts, accountState, flappingOf, routedAccountFacts } from "../../providers/usage/usageStatus";
import { daemonPlacement } from "../../providers/capacity/daemonPlacement";
import { type ServingAccount, servingAccount } from "./servingAccount";
import { computed, type ComputedRef } from "vue";

/* WHERE A TURN ON ONE PICK RUNS, AND WHAT THAT ACCOUNT'S ALLOWANCE SAYS: the one reading behind the composer's Send and
   every press that starts an agent (a Fix button, a refactor, a new chat's opening words). Each used to answer it its own
   way or not at all: the composer turned Send into a booking for a spent account's reopen, while a run button sent the
   same model's run straight into a refusal (2026-10-28). Reactive: it reads the account lists, their freshest readings
   and every refusal on file, so a computed over it moves when any of them does. */

/** The turn a press would start, as far as who pays for it. */
export interface RunTarget {
    readonly provider: AgentProvider;
    readonly harness: AgentHarness;
    // The model the turn names; empty for the provider's own default.
    readonly model: string;
    // The account the chat holds, picked or on its record; undefined leaves it to the daemon's placement.
    readonly account?: string | undefined;
}

/** Where that turn runs and the verdict on it. */
export interface RunServing {
    // The account it runs on (servingAccount); undefined for a translator's subscription, which balances its own.
    readonly account: ServingAccount | undefined;
    // That account's verdict for the model, or, for a subscription, the pool's: what says a press meets a spent allowance.
    readonly state: AccountState | undefined;
    // Whose allowance `state` was read off, and so whose resets the turn goes by: `account`, or, for a subscription, the
    // credential its next request is placed on (poolRow). Never named on a turn. A Kimi chat was offered no reset to send
    // at, its five hours read and all, because only `account` was asked (2026-12-28).
    readonly payer: string | undefined;
}

/* ONE ACCOUNT PER CHAT, FOR EVERY SURFACE: the row the picker marks IS the account the composer's Send, the Continue
   strip, a waiting message and Usage left read, and the one a press runs on. There used to be two answers, the account the
   chat held and the one the daemon would quietly move its next turn to, equal except where the held one was spent or
   switched off: the very case each surface exists to say something about. Every fix moved one surface from one answer to
   the other (2026-10-28, -29, -11-12, -11-15, -12-24), and the last left a chat marked as on a spent account beside a
   plain Send that was going to run somewhere else; clicking the marked row turned the same Send into a schedule
   (2026-12-25). So a chat holding an account is on it, whatever it reads, and this takes no word on whether that account
   was picked or remembered: that is what one press names to the daemon (turnRequest.ts accountIntent), never what is
   shown. A press that goes past a spent or blocked reading names the account it was shown on (composerSelection.ts
   turnSettings `insist`), so the daemon tries it rather than moving the turn; another account with room is offered as a
   press of its own (scheduledSend.ts, ChatContinueStrip.vue).

   THE ONE PLACE A WINDOW WORKS IT OUT, over the rows below, which carry every fact the daemon's own pick reads (placement.ts unnamedPlacement, account-reach.ts): each account's
   verdict for the model, whether its organisation keeps switching it off (the switch-offs the refusals feed carries), and
   only the accounts the person may run on. Before 2026-11-15 the picker and the composer each built their own rows, and
   neither carried the flapping mark the daemon ranks by: the picker ticked an account as "Auto" that the daemon ranked
   behind another, so a chat sent without a click ran on an account nobody had been shown. Since 2026-11-19 a turn naming
   no account shows where the daemon itself says it would run it (usage.placement, asked with the chat's loop and
   narrowed by the daemon to the accounts this person may run on), which also counts the load on each account; the rows'
   own ranking only stands in against a daemon without that answer, or until it lands. */

// The provider's accounts that could carry the turn, each judged for its model, in the provider's own order (the order
// the daemon breaks ties by): a subscription's credentials, or the native accounts that serve the chosen loop and that
// the person may run on (aiReach.ts, as the daemon narrows a person's turn), each marked where it flaps.
const accountRows = (target: RunTarget, subscription: ReturnType<typeof subscriptionProviderOn>, loop: AgentLoop) => {
    const model = target.model === `` ? undefined : { id: target.model };
    if (subscription !== undefined) {
        return translatorAccounts.value[subscription].map((entry) => ({ id: entry.name, state: accountState(target.provider, routedAccountFacts(entry), model) }));
    }
    const flapping = flappingOf(target.provider);
    return (providerAccounts.value[target.provider] ?? [])
        .filter((entry) => accountServesLoop(target.provider, loop, entry) && mayRunOn(target.provider, entry.id))
        .map((entry) => ({ id: entry.id, state: accountState(target.provider, accountFacts(entry), model), flapping: flapping.has(entry.id) }));
};

// The credential that speaks for a subscription's pool. The sandbox places each of its requests by the same ranking
// (translator-gateway.ts), independently of any account pick: any usable credential keeps the pool runnable, and when none
// can serve, the earliest reopening is the pool's, never the first row's. A credential whose plan does not include the
// model is no part of its pool (plan-pools.ts fleetOf).
const poolRow = <T extends { readonly state: AccountState }>(all: readonly T[]): T | undefined => {
    const fleet = all.filter((row) => !offPlanVerdict(row.state));
    const rows = fleet.length > 0 ? fleet : all;
    const preferred = preferredAccount(rows);
    if (preferred?.state.kind === `ready` || preferred?.state.kind === `unknown`) {
        return preferred;
    }
    return rows.reduce<T | undefined>((best, row) => {
        const at = reopensAtOf(row.state);
        const bestAt = best === undefined ? undefined : reopensAtOf(best.state);
        return at !== undefined && (bestAt === undefined || at < bestAt) ? row : best;
    }, preferred);
};

/**
 * The account a chat on `target` is on and its next turn runs on, with that account's verdict: the one it holds, else
 * where the daemon says it would place a turn naming none (`placement`, daemonPlacement.ts by default).
 */
export const runServing = (target: RunTarget, placement: typeof daemonPlacement = daemonPlacement): RunServing => {
    const subscription = subscriptionProviderOn(target.provider, target.harness);
    const loop = selectedLoop(offeredLoops(target.provider), target.harness);
    const rows = accountRows(target, subscription, loop);
    if (subscription !== undefined) {
        const pool = poolRow(rows);
        return { account: undefined, state: pool?.state, payer: pool?.id };
    }
    const placed = target.account === undefined ? placement(target.provider, target.model, loop) : undefined;
    const account = servingAccount(rows, { account: target.account, placed });
    return { account, state: rows.find((row) => row.id === account?.id)?.state, payer: account?.id };
};

/**
 * When a turn on this verdict should go instead of now (epoch ms): the spent allowance's reopen, while still ahead of
 * `now`. Undefined to go now: room, nothing measured, a spent reading naming no reopening (only the provider can say),
 * or a reopening the clock already passed (a stale reading, which a plain press is the honest answer to).
 */
export const spentUntilOf = (state: AccountState | undefined, now: number): number | undefined => {
    const at = state === undefined ? undefined : reopensAtOf(state);
    return at === undefined || at * 1_000 <= now ? undefined : at * 1_000;
};

interface RunPick {
    readonly provider: string;
    readonly model: string;
    readonly account?: string | undefined;
    readonly harness?: string | undefined;
}

// ONE READING OF A PICK FOR EVERY BUTTON THAT NAMES IT. A list of findings has a run button on each row, nearly all on one
// pick, and each worked the accounts and their readings out for itself: 150 rows, 150 times over, again on every change.
// derived from the account lists alone, made again when they move; as many as the picks buttons name.
const servingOf = new Map<string, ComputedRef<AccountState | undefined>>();
const pickState = (pick: RunPick): AccountState | undefined => {
    const key = JSON.stringify([pick.provider, pick.model, pick.account, pick.harness]);
    const held = servingOf.get(key);
    if (held !== undefined) {
        return held.value;
    }
    const target: RunTarget = {
        provider: pick.provider,
        // A loop this build does not name is judged as the provider's own: its accounts are the ones that would pay.
        harness: AgentHarnessSchema.catch(`native`).parse(pick.harness ?? `native`),
        model: pick.model,
        account: pick.account,
    };
    const made = computed(() => runServing(target).state);
    servingOf.set(key, made);
    return made.value;
};

/**
 * When a run started now on a run button's pick would start by itself (epoch ms), its allowance spent until then; undefined
 * when it goes now.
 */
export const runSpentUntil = (pick: RunPick, now: number): number | undefined => spentUntilOf(pickState(pick), now);
