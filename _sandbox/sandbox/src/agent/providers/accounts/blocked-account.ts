import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { judgedOnLoop, moveTarget, type PlaceDeps } from "./placement.js";

// Where a turn goes whose remembered account cannot serve it, on the records alone: nothing is asked of the provider to find out.
// Explicit account intent still attempts it (picker, automation, named press or booked move), allowing the real refusal or recovery to speak.
// Check during planning because named credential routing is unfiltered. Spent, reconnect-required and temporary benches use their own wait/fix paths.

// Every provider's accounts are judged by the one rule, which reads a Claude account's seat mark and a Cursor account
// refused outright (`[role_forbidden]`) off the refusal ledger alike.

export type AccountRoute =
    // Run where routingFor points.
    | { readonly kind: "keep" }
    // Moved to a ready account of the same provider; the conversation follows (switchAccount's profile write). `reach`
    // marks a move off an account the people it works for may not use (agent/run/decide/account-reach.ts) rather than
    // one that cannot serve, `avoided` with it where it is one the conversation keeps off instead; `spent` a move off
    // one the records call spent (account-placement.ts offSpentAccount), which a person's own pick overrides; `cold` a
    // move off one that can serve, onto one with clearly more room, made because the cache had expired
    // (account-placement.ts). `labels` are both accounts' own names, read with their verdicts, for the row the move
    // leaves in the chat (turn-plan.ts), which names accounts, never ids.
    | {
          readonly kind: "move";
          readonly from: string;
          readonly to: string;
          readonly labels: AccountLabels;
          readonly reason: string;
          readonly reach?: true;
          readonly avoided?: true;
          readonly spent?: true;
          readonly cold?: true;
      }
    // Nothing of the provider's can serve: a turn the sandbox started is refused before anything spawns, the words held; a
    // person's is tried on the account anyway (turn-facts.ts accountRouteOf).
    | { readonly kind: "held"; readonly account: string; readonly reason: string };

/** The two accounts of a move by their own names. */
export interface AccountLabels {
    readonly from: string;
    readonly to: string;
}

const KEEP: AccountRoute = { kind: "keep" };

/**
 * Where a turn goes when the account its conversation remembers is blocked. `named` is the account the turn itself
 * names, `remembered` the one routingFor fills in from the conversation's profile. Any loop whose turns name an account
 * (a routed subscription's conversation is bound to none: the daemon's gateway places each of its requests,
 * translator-gateway.ts), moved among the accounts serving that loop (placement.ts judgedOnLoop): Claude's carry the
 * seat marks, and every one's the entitlement refusals on file.
 */
export const offBlockedAccount = async (
    deps: PlaceDeps,
    turn: {
        readonly provider: AgentProvider;
        readonly harness: AgentHarness;
        readonly named: string | undefined;
        readonly remembered: string | undefined;
        readonly model: string | undefined;
    },
): Promise<AccountRoute> => {
    const { provider, named, remembered, model } = turn;
    if (named !== undefined || remembered === undefined) {
        return KEEP;
    }
    // One reading for both questions, judged for the model the turn spends, as the limit move's destination is.
    const accounts = await judgedOnLoop(deps, provider, turn.harness, model);
    if (accounts === undefined) {
        return KEEP;
    }
    const current = accounts.find((account) => account.id === remembered);
    const state = current?.state;
    if (state?.kind !== "blocked" || state.fix !== "admin") {
        return KEEP;
    }
    // Proven room; where the plan publishes no reading to prove any (Cursor's, Devin's), or every account with a reading
    // is refused, an account nothing has refused: the move every subsystem makes (placement.ts moveTarget, over the rule
    // the limit move and the editor's offer read too, account-moves.ts).
    const to = await moveTarget(
        deps,
        provider,
        model,
        accounts.filter((account) => account.id !== remembered),
        "unservable",
    );
    if (to !== undefined) {
        return { kind: "move", from: remembered, to: to.id, labels: { from: current?.label ?? remembered, to: to.label }, reason: state.reason };
    }
    // With nowhere to go, only an account whose mark a person can lift is held for it; any other runs where it was routed
    // and is refused in a second, which tells whoever asked, since a hold nobody can end would wait out a day.
    return providerHas(provider, "seatMark") ? { kind: "held", account: remembered, reason: state.reason } : KEEP;
};

// The words a turn the sandbox started is refused with, held for want of an account: the provider's own reason, then what
// works from there.
export const heldForAccountMessage = (provider: AgentProvider, reason: string): string => {
    const said = reason.trim();
    const label = providerLabel(provider);
    return (
        `The ${label} account this conversation runs on cannot serve it: ${said}${/[.!?]$/.test(said) ? "" : "."} ` +
        `No other connected ${label} account can serve right now. Once your organisation's admin turns access back on, ` +
        `send a message here, or press refresh on the usage panel, and the account is used again. ` +
        `Or connect another ${label} account in Sandbox ▸ Agent.`
    );
};
