import { failureTraitsOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { AgentStatus, AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { opt } from "../../opt.js";
import type { ConversationState, HeldRecord } from "../actor/conversation-state.js";
import { heldReopen } from "../actor/limit-booking.js";
import { type Ending, type PersistedAgent, profileOn } from "./agents-store.js";
import { pickOnceMoved, posturesOnceMoved } from "./pick/pick-entries.js";

// A spent allowance's ending as the card states it: its failure fields and the hold the actor keeps. Whether and when
// the hold goes again is not stated here: the card's `next` derives it from the hold (conversation-next.ts). Read by the
// registry's projection (agents-registry.ts).

// The spent allowance's hold as the conversation's actor keeps it right now: the one the resume pass would fire. The
// stored ending says what the refusal held; this says whether it still stands. A hold goes without any turn ending: a
// parent cancels its paused child (children.ts cancelChild), the resume pass gives it up, its one dispatch goes out and
// the start is refused.
export const limitHold = (state: ConversationState | undefined): HeldRecord | undefined =>
    state?.resume.held?.reason === "limit" ? state.resume.held : undefined;

// The failure fields, only while the card still reads as `error`; once the standing has moved on, they would describe a
// turn the board no longer shows as the last word. A spent allowance's are the rate limit's, held only while the actor
// still holds the turn (limitHold), and its reopen the one in front of where the hold goes, as the resume pass last read
// it (limit-booking.ts heldReopen), else the refusal's own.
export const reportedFailure = (
    ending: Ending,
    status: AgentStatus,
    hold: HeldRecord | undefined,
): Partial<Pick<AgentSummary, "failure" | "failureCode" | "failureKind" | "failureOwn" | "failureRepeats" | "limitResetsAt" | "limitHeld">> => {
    if (status !== "error") {
        return {};
    }
    switch (ending.kind) {
        case "failed":
            return {
                ...opt("failure", ending.failure),
                ...opt("failureCode", ending.code),
                ...opt("failureKind", failureTraitsOf(ending.code)?.kind),
                ...opt("failureOwn", ending.own),
                // Said from the second: once is a failure, twice the same one with nothing run is a wall.
                ...opt("failureRepeats", ending.repeats !== undefined && ending.repeats >= 2 ? ending.repeats : undefined),
            };
        case "limited":
            return {
                ...opt("failure", ending.failure),
                failureCode: "rate_limit",
                failureKind: "limit",
                ...opt("limitResetsAt", heldReopen(hold) ?? ending.resetsAt),
                ...opt("limitHeld", ending.held && hold !== undefined ? true : undefined),
            };
        default:
            return {};
    }
};

// The entry moved to `account` (the registry's `switchAccount`). A spent allowance's ending is re-stated for the pick:
// the reset the card states for the picked account (none where it has room), in the same write, so the card never shows
// the refused account's clock in between.
export const switchedEntry = (
    entry: PersistedAgent,
    account: string,
    limit: { readonly resetsAt?: number } | undefined,
    pin?: { readonly at: number },
): PersistedAgent => {
    const { pick: _before, ...rest } = entry;
    const moved = {
        ...rest,
        profile: profileOn(entry.profile, account, pin),
        postures: posturesOnceMoved(entry, account, pin),
        ...opt("pick", pickOnceMoved(entry, account, pin)),
    };
    if (limit === undefined || entry.ending.kind !== "limited") {
        return moved;
    }
    const { failure, held } = entry.ending;
    return { ...moved, ending: { kind: "limited", ...opt("failure", failure), ...opt("resetsAt", limit.resetsAt), held } };
};

// The ending a land that says only where the work went leaves standing (SettleFlush.keepsEnding). Read as a finish, a
// parent's `merge` of two children a spent quota had stopped filed both as Landed, though neither had finished and
// their work had reached only the parent's checkout (2026-11-07, sub-calm-vale-caq9 and sub-kind-meadow-iqwe). The
// settle dropped any re-run a spent allowance had booked, so a limit no longer waits on one, as a restart reads it.
export const keptEnding = (before: Ending): Ending => (before.kind === "limited" ? { ...before, held: false } : before);
