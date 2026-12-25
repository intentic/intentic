import { aiAccountAllowed } from "@intentic/sandbox-contract/schemas/members";
import { parentOfActor } from "../auth/principal.js";

// THE AI ACCOUNTS A CONVERSATION KEEPS OFF: its own list (`postures.avoidAccounts`, sandbox-contract
// schemas/avoid-accounts.ts says why) and every list up the conversations that started it, read live, so an account an
// owner takes a campaign off mid-run holds from its subagents' next turns too. It joins what the people the conversation
// works for may use in the one reach every placement asks (secrets/credential-reach.ts AccountReach): the turn's own
// account, a spent allowance's move, the fan-out budget.

export interface AvoidEntry {
    readonly postures?: { readonly avoidAccounts?: readonly string[] | undefined } | undefined;
    readonly identity: { readonly startedBy?: string | undefined };
}

// What a turn starting now adds before its conversation is on record: who starts it, and the list it opens with.
export interface AvoidOpening {
    readonly startedBy?: string | undefined;
    readonly avoid?: readonly string[] | undefined;
}

export const avoidedAccountsOf = (
    entryOf: (id: string) => AvoidEntry | undefined,
    conversationId: string | undefined,
    opening: AvoidOpening = {},
): ReadonlySet<string> => {
    const avoided = new Set<string>();
    const seen = new Set<string>();
    let id = conversationId;
    while (id !== undefined && !seen.has(id)) {
        seen.add(id);
        const entry = entryOf(id);
        // Only the conversation itself can be missing for want of having opened; a parent gone from the record says nothing.
        const held = entry ?? (id === conversationId ? { postures: { avoidAccounts: opening.avoid }, identity: { startedBy: opening.startedBy } } : undefined);
        for (const key of held?.postures?.avoidAccounts ?? []) {
            avoided.add(key);
        }
        id = parentOfActor(held?.identity.startedBy);
    }
    return avoided;
};

/** Whether a list keeps a turn off one account of a provider; `account` undefined asks about the provider as a whole. */
export const avoids = (avoided: ReadonlySet<string>, provider: string, account: string | undefined): boolean =>
    avoided.size > 0 && aiAccountAllowed(avoided, provider, account);
