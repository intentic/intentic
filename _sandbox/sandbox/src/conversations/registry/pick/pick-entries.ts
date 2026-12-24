import type { AgentPick } from "@intentic/sandbox-contract/schemas/agent-pick";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import { type PersistedAgent, profileOn, type StoredProfile } from "../agents-store.js";
import { routingFor, sameLoop } from "../routing.js";
import { type StandingPick, standingAt } from "./standing-pick.js";

// How a person's standing pick (standing-pick.ts) is written on its conversation's entry: made, opened by the turn that
// takes it, and followed by the account it names. Read by the registry alone (agents-registry.ts).

/** The entry with this pick standing, in place of any before it. */
export const pickedEntry = (entry: PersistedAgent, pick: AgentPick, now: number): PersistedAgent => ({ ...entry, pick: standingAt(pick, entry.pick, now) });

/**
 * The record a turn opens on, and the pick left standing after it. A turn that takes the pick's account on the runtime
 * the record holds opens on a record already moved and pinned there, as a pick made at rest leaves it
 * (switch-account.ts), so its session is carried rather than retired; a pick made since the turn was routed stays.
 */
export const openedOnPick = (
    { profile, pick }: Pick<PersistedAgent, "profile" | "pick">,
    turn: { readonly profile: TurnProfile; readonly pickSeen?: number },
): { readonly profile: StoredProfile; readonly pick: StandingPick | undefined } => {
    if (pick === undefined || pick.at !== turn.pickSeen) {
        return { profile, pick };
    }
    const { provider, harness, account } = routingFor(profile, turn.profile);
    if (account === undefined || account !== pick.account || provider !== profile.provider || !sameLoop(profile, harness)) {
        return { profile, pick: undefined };
    }
    return { profile: profileOn(profile, account, { at: pick.at }), pick: undefined };
};

/**
 * The entry's pick once its conversation was moved to `account` of the provider it runs on. A person's own move (`pin`, an
 * older editor's `switchAccount`) is their newer word: a pick of that provider goes on the account, and one of another
 * provider is taken back. The sandbox's move of a turn off an account that cannot serve says nothing of the next one.
 */
export const pickOnceMoved = ({ profile, pick }: Pick<PersistedAgent, "profile" | "pick">, account: string, pin: { readonly at: number } | undefined): StandingPick | undefined => {
    if (pick === undefined || pin === undefined) {
        return pick;
    }
    return pick.provider === profile.provider ? { ...pick, account } : undefined;
};

/** The entry with every mention of a superseded account naming the survivor it merged into; the same one where it has none. */
export const repointedEntry = (entry: PersistedAgent, from: string, to: string): PersistedAgent => {
    const { profile, pick } = entry;
    const moved = profile.account === from ? { ...entry, profile: profileOn(profile, to) } : entry;
    return pick?.account === from ? { ...moved, pick: { ...pick, account: to } } : moved;
};
