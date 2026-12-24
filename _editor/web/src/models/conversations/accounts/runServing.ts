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
    // The account the turn names, or the one the conversation's record holds; undefined leaves it to the runtime.
    readonly account?: string | undefined;
    // Whether the turn names `account` (turnRequest.ts accountIntent) rather than leaving it to the conversation's record.
    readonly named?: boolean | undefined;
}

/** Where that turn runs and the verdict on it. */
export interface RunServing {
    // The account it runs on (servingAccount); undefined for a translator's subscription, which balances its own.
    readonly account: ServingAccount | undefined;
    // That account's verdict for the model, or, for a subscription, the pool's: what says a press meets a spent allowance.
    readonly state: AccountState | undefined;
}

/* THE ONE PLACE A WINDOW WORKS OUT WHERE A TURN RUNS. The composer's Send, a run button's allowance, the account a chat's
   first turn names (composerSelection.ts turnSettings) and the row marked as a chat's (accountOn) all read it over the rows below,
   which carry every fact the daemon's own pick reads (placement.ts unnamedPlacement, account-reach.ts): each account's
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

// The translator balances its subscriptions, independently of any account pick: any usable credential keeps the pool
// runnable, and when none can serve, the earliest reopening is the pool's, never the first row's. A credential whose plan
// does not include the model is no part of its pool (plan-pools.ts fleetOf).
const poolState = (all: readonly { readonly state: AccountState }[]): AccountState | undefined => {
    const fleet = all.filter((row) => !offPlanVerdict(row.state));
    const rows = fleet.length > 0 ? fleet : all;
    const preferred = preferredAccount(rows)?.state;
    if (preferred?.kind === `ready` || preferred?.kind === `unknown`) {
        return preferred;
    }
    return rows.reduce<AccountState | undefined>((best, row) => {
        const at = reopensAtOf(row.state);
        const bestAt = best === undefined ? undefined : reopensAtOf(best);
        return at !== undefined && (bestAt === undefined || at < bestAt) ? row.state : best;
    }, preferred);
};

/**
 * Where a turn on `target` runs and that account's verdict, by the daemon's own placement rules (servingAccount): for a
 * turn naming no account, where the daemon says it would run it (`placement`, daemonPlacement.ts by default).
 */
export const runServing = (target: RunTarget, placement: typeof daemonPlacement = daemonPlacement): RunServing => {
    const subscription = subscriptionProviderOn(target.provider, target.harness);
    const loop = selectedLoop(offeredLoops(target.provider), target.harness);
    const rows = accountRows(target, subscription, loop);
    if (subscription !== undefined) {
        return { account: undefined, state: poolState(rows) };
    }
    // Asked for a turn that leaves the account to the daemon, or to the conversation's record, which it may move the turn
    // off: one naming an account runs there.
    const placed = target.named === true && target.account !== undefined ? undefined : placement(target.provider, target.model, loop, target.account);
    const account = servingAccount(target.provider, rows, { account: target.account, named: target.named === true, placed });
    return { account, state: rows.find((row) => row.id === account?.id)?.state };
};

/**
 * The account a chat is on: what the picker and Usage left mark as its own. The one it holds, whatever that one reads,
 * else where a turn naming none would be placed. Never where the daemon would move the next turn off a spent or refused
 * account (runServing): 2026-12-24, a chat held on a spent account was drawn on another one with room, which nobody had
 * picked and which its held turn was not going to run on either.
 */
export const accountOn = (chat: Omit<RunTarget, "named">, placement: typeof daemonPlacement = daemonPlacement): ServingAccount | undefined =>
    runServing({ ...chat, named: true }, placement).account;

/**
 * When a turn on this verdict should go instead of now (epoch ms): the spent allowance's reopen, while still ahead of
 * `now`. Undefined to go now: room, nothing measured, a spent reading naming no reopening (only the provider can say),
 * or a reopening the clock already passed (a stale reading, which a plain press is the honest answer to).
 */
export const spentUntilOf = (state: AccountState | undefined, now: number): number | undefined => {
    const at = state === undefined ? undefined : reopensAtOf(state);
    return at === undefined || at * 1_000 <= now ? undefined : at * 1_000;
};

/**
 * When a run started now on a run button's pick would start by itself (epoch ms), its allowance spent until then; undefined
 * when it goes now. A fresh conversation has no record, so an account in the pick is one the turn names.
 */
export const runSpentUntil = (
    pick: { readonly provider: string; readonly model: string; readonly account?: string | undefined; readonly harness?: string | undefined },
    now: number,
): number | undefined =>
    spentUntilOf(
        runServing({
            provider: pick.provider,
            // A loop this build does not name is judged as the provider's own: its accounts are the ones that would pay.
            harness: AgentHarnessSchema.catch(`native`).parse(pick.harness ?? `native`),
            model: pick.model,
            account: pick.account,
            named: pick.account !== undefined,
        }).state,
        now,
    );
