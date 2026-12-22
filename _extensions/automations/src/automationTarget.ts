import type { AutomationTarget } from "@intentic/sandbox-contract/schemas/automations";

// WHAT A PASSING CHECK SETS OFF, as the form holds it: one kind, and beside it the field each kind needs, kept while another
// is picked so a change of mind loses nothing. `targetDraftOf` and `targetOf` are each other's inverse.

/** `agent` is what every automation did before it had a choice, stored as no target at all. */
export type TargetKind = AutomationTarget[`kind`];

export interface TargetDraft {
    target: TargetKind;
    conversationId: string;
    /** Whose assistant it wakes, by address. */
    member: string;
    /** An extension's own target: set only by that extension, kept as loaded, never offered. */
    extension: string;
    handler: string;
}

export const targetDraftOf = (target: AutomationTarget | undefined): TargetDraft => ({
    target: target?.kind ?? `agent`,
    conversationId: target?.kind === `conversation` ? target.conversationId : ``,
    member: target?.kind === `assistant` ? target.member : ``,
    extension: target?.kind === `extension` ? target.extension : ``,
    handler: target?.kind === `extension` ? target.handler : ``,
});

/**
 * The kinds a trigger may set off. A listener answers whoever wrote, so it only ever starts an agent: the daemon refuses any
 * other target there. A source nobody is behind (TriggerSource.unanswered) may wake a conversation or a person's assistant.
 */
export const targetKindsOf = (trigger: { readonly listens: boolean; readonly unanswered: boolean }): readonly TargetKind[] =>
    !trigger.listens ? [`agent`, `conversation`, `assistant`, `notify`] : trigger.unanswered ? [`agent`, `conversation`, `assistant`] : [`agent`];

/** The picked kind where the trigger offers it, else a new agent; an extension's own is kept wherever there is a choice. */
export const standingTarget = (picked: TargetKind, offered: readonly TargetKind[]): TargetKind =>
    offered.includes(picked) || (picked === `extension` && offered.length > 1) ? picked : `agent`;

/** The target as stored, for the kind that stands: absent for a new agent. */
export const targetOf = (kind: TargetKind, draft: TargetDraft): AutomationTarget | undefined => {
    switch (kind) {
        case `agent`:
            return undefined;
        case `conversation`:
            return { kind, conversationId: draft.conversationId.trim() };
        case `assistant`:
            return { kind, member: draft.member };
        case `notify`:
            return { kind };
        // Kept as loaded: only the extension itself points an automation at its code (the daemon refuses anyone else).
        case `extension`:
            return { kind, extension: draft.extension, handler: draft.handler };
    }
};
