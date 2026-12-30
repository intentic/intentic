// Routes what was said to a role by name, preferring a new session to mixing unrelated worktrees and contexts. Priority:
// the person's assistant, always and alone, while Home is on screen, since working out where words belong is its work; then
// explicit "new session"; a recent waiting question in the last-wake or visible conversation; a recent last-wake exchange;
// the visible conversation if recently active or running; otherwise a new session, on the role that was called.
// A CONVERSATION GOES ON ONLY FOR ITS OWN NAME (2026-12-30): calling another role is how a person says it is not this one
// they mean, on Home too, so a conversation that answers to a different name is passed over (`answers`).
// Pure decision only: the listener gathers context and carries out the result.

/** How long after the last thing said in a conversation it still counts as the exchange under way. */
export const FOLLOW_UP_MS = 10 * 60_000;

/** One conversation as the rule reads it. */
export interface WakeTarget {
    readonly id: string;
    /** A card in it waits for the person's answer. */
    readonly asking: boolean;
    /** A turn runs in it now. */
    readonly running: boolean;
    /** When anything was last said in it, by either side (epoch ms); undefined for a chat with nothing in it. */
    readonly lastSaidAt: number | undefined;
    /** The name that was called is the one it answers to, or no name was said. */
    readonly answers: boolean;
}

export interface WakeSituation {
    readonly now: number;
    /** The request opened by asking for a new session. */
    readonly askedForNew: boolean;
    /** The conversation the last wake went to, while it is still open in this window. */
    readonly thread: WakeTarget | undefined;
    /** The conversation in front of the person: the focused chat, while the page is on screen. */
    readonly onScreen: WakeTarget | undefined;
    /** The person's assistant, while Home is on screen. */
    readonly assistant: WakeTarget | undefined;
}

export type WakeRoute =
    | { readonly kind: `answer`; readonly id: string; readonly why: `thread` | `screen` | `home` }
    | { readonly kind: `continue`; readonly id: string; readonly why: `thread` | `screen` | `home` }
    | { readonly kind: `new`; readonly why: `asked` | `nothing-recent` };

/** Something was said in it within the follow-up window, or it is working now. */
export const recent = (target: WakeTarget, now: number): boolean =>
    target.running || (target.lastSaidAt !== undefined && now - target.lastSaidAt < FOLLOW_UP_MS);

export const routeWake = ({ now, askedForNew, thread, onScreen, assistant }: WakeSituation): WakeRoute => {
    if (assistant?.answers === true) {
        return { kind: assistant.asking ? `answer` : `continue`, id: assistant.id, why: `home` };
    }
    if (askedForNew) {
        return { kind: `new`, why: `asked` };
    }
    const live = (target: WakeTarget | undefined): target is WakeTarget => target !== undefined && target.answers && recent(target, now);
    if (live(thread) && thread.asking) {
        return { kind: `answer`, id: thread.id, why: `thread` };
    }
    if (live(onScreen) && onScreen.asking) {
        return { kind: `answer`, id: onScreen.id, why: `screen` };
    }
    if (live(thread)) {
        return { kind: `continue`, id: thread.id, why: `thread` };
    }
    if (live(onScreen)) {
        return { kind: `continue`, id: onScreen.id, why: `screen` };
    }
    return { kind: `new`, why: `nothing-recent` };
};

/** The other place the same words could go, for the switch offered while they wait to be sent. */
export const alternativeOf = (route: WakeRoute, situation: WakeSituation): WakeRoute | undefined => {
    const { assistant, thread, onScreen } = situation;
    if (route.kind !== `new`) {
        return route.why === `home` ? undefined : { kind: `new`, why: `asked` };
    }
    // From a new session back to the conversation that was nearest to being continued: Home's assistant, the last wake's, else
    // the one on screen, whoever it answers to.
    if (assistant !== undefined) {
        return { kind: `continue`, id: assistant.id, why: `home` };
    }
    const back = thread ?? onScreen;
    return back === undefined ? undefined : { kind: `continue`, id: back.id, why: thread === undefined ? `screen` : `thread` };
};

// The last moment anything was said in a run of rows: a person's rows carry `sentAt`, the agent's and notices `openedAt`.
export const lastSaidAt = (rows: readonly { readonly sentAt?: number; readonly openedAt?: number }[]): number | undefined => {
    let latest: number | undefined;
    // The newest rows are at the end, and the clock only moves forward along them; a few from the end is enough unless
    // they are unstamped (older records), so the scan goes on until a stamp is found.
    for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        const at = row?.sentAt ?? row?.openedAt;
        if (at !== undefined) {
            latest = Math.max(latest ?? 0, at);
            if (rows.length - index > 4) {
                break;
            }
        }
    }
    return latest;
};
