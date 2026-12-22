import type { AutoApproveMark } from "@intentic/sandbox-contract/schemas/auto-approve";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";

// HOW MUCH A CHAT WITH AN AGENT ON THIS COMPUTER ASKS, as its pill reads it. In a sandbox the mode is each message's; here
// running without asking is the conversation's own mark (`autoApprove`, _devices/host-agents), since it can be put on from
// a permission card, from the board, or in another window, and holds until somebody takes it back. So the pill says what
// the mark says, and picking the asking mode or the other is putting it off or on.

/** What the pill reads. `live` is what the running turn said of itself, `picked` this window's own pick. Pure. */
export const computerMode = (reading: {
    readonly live: PermissionMode | undefined;
    readonly streaming: boolean;
    readonly picked: PermissionMode;
    /** The conversation's card, once the computer has it on record. */
    readonly card: { readonly autoApprove?: AutoApproveMark } | undefined;
}): PermissionMode => {
    if (reading.streaming && reading.live !== undefined) {
        return reading.live;
    }
    if (reading.card === undefined || reading.picked === `plan`) {
        return reading.picked;
    }
    return reading.card.autoApprove === `own` ? `bypassPermissions` : `default`;
};

/** The mark a pick puts on or takes off a conversation already on record; undefined where the pick changes none. Pure. */
export const markOf = (picked: PermissionMode, card: { readonly autoApprove?: AutoApproveMark } | undefined): boolean | undefined => {
    if (card === undefined || picked === `plan`) {
        return undefined;
    }
    const on = picked === `bypassPermissions`;
    return on === (card.autoApprove === `own`) ? undefined : on;
};
