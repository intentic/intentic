import type { Ref } from "vue";

/* REPAIR (2026-10-09): an agent that runs in the app on this computer, outside every sandbox, for when a sandbox or its
   engine is down: the moment the workspace's own agents cannot help. Its hands are `ic` (doctor, fix, restart, rollback,
   the engine) and read-only checks of the PC; it has no shell and cannot touch the reader's files. Anything that changes
   something waits for the reader's Allow. Its model is reached through the platform with the reader's session, so it
   works with every sandbox down; signed out, it still runs the checks and offers the fixes, without the conversation. */

/** One tool call of Repair's, drawn as a row under its message. */
export interface LocalRepairTool {
    readonly name: string;
    readonly state: `running` | `done` | `failed` | `needsApproval` | `refused`;
    /** What it is doing or found, in the reader's words. */
    readonly summary: string;
    /** Full tool output for the Details disclosure. */
    readonly detail?: string;
    /** Set while it waits for the reader: answered with `answer`. */
    readonly approvalId: string | undefined;
}

export interface LocalRepairMessage {
    readonly id: string;
    readonly role: `user` | `assistant` | `tool`;
    readonly text: string;
    readonly tool: LocalRepairTool | undefined;
}

export interface LocalRepairSession {
    /** `offline`: no model could be reached; `signedOut`: checks and fixes only, no conversation; `waiting`: a tool needs Allow. */
    readonly state: `idle` | `thinking` | `waiting` | `offline` | `signedOut`;
    readonly messages: readonly LocalRepairMessage[];
    /** When Repair's daily allowance resets (ISO 8601), while it is spent; the checks and fixes still work meanwhile. */
    readonly allowanceResetsAt?: string;
}

/** Where Repair was opened from, which it starts looking at. */
export interface LocalRepairContext {
    /** The sandbox the reader was trying to reach. */
    readonly slug?: string;
    /** `recovery` (the workspace stopped answering), `setup` (a setup failed), `tray`, `link`. */
    readonly from?: string;
    /** What the reader saw, as the opener said it. */
    readonly reason?: string;
}

export interface LocalRepairHost {
    readonly session: Readonly<Ref<LocalRepairSession>>;
    /** Opens a session, or carries on the one open, looking first at `context`. */
    start(context?: LocalRepairContext): Promise<void>;
    send(text: string): Promise<void>;
    answer(approvalId: string, allow: boolean): Promise<void>;
    /** Forget the conversation; nothing it did is undone. */
    reset(): Promise<void>;
}
