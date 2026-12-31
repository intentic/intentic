import { within } from "@intentic/base/async";
import type { SessionJudge } from "../opencode-permissions.js";

// WHO SPEAKS FOR A SESSION WHEN NOBODY DOES YET. A server that outlives the daemon goes on asking: the turn that answers for
// a session may be one this daemon has still to take up, or may never come. So where servers are held nothing is let
// through for want of a turn: whoever asks for a session with none waits while one may still come, and hears there is
// none otherwise, which every asker reads as a refusal.

// How long a session nobody was told to expect gets for its turn to speak up: a subagent's first call can be asked about
// before the turn has read, on a stream of its own, that the session was opened.
const GRACE_MS = 10_000;

// A recovery that never says it is over (its pass failed) stops holding askers up after this.
const RECOVERY_MOST_MS = 10 * 60_000;

export interface SessionDoor {
    /** The turn answering for a session, once there is one; undefined where none is coming. */
    readonly judgeOf: (session: string) => Promise<SessionJudge | undefined>;
    /** A turn may still take this session up. */
    readonly expects: (session: string) => boolean;
    /** Anything is still expected at all: a cut turn, or the recovery that takes them up. */
    readonly waiting: () => boolean;
    /** The sessions of cut turns that may be gone on with, while the boot's recovery is still to say which are. */
    readonly expect: (roots: Iterable<string>) => void;
    /** A cut turn's session has its turn, or gets none. */
    readonly settle: (root: string) => void;
    /** The recovery has been through every cut turn. */
    readonly recovered: () => void;
    readonly expected: () => readonly string[];
    /** A session opened beneath another, whose turn answers for it too. */
    readonly child: (session: string, parent: string) => void;
    /** The judges changed: whoever waits looks again. */
    readonly changed: () => void;
}

export const sessionDoor = (judges: ReadonlyMap<string, SessionJudge>, graceMs: number = GRACE_MS): SessionDoor => {
    const roots = new Set<string>();
    const parents = new Map<string, string>();
    let recoveringUntil = 0;
    let news = Promise.withResolvers<void>();
    const changed = (): void => {
        news.resolve();
        news = Promise.withResolvers();
    };
    const rootOf = (session: string): string => {
        const parent = parents.get(session);
        return parent === undefined ? session : rootOf(parent);
    };
    const recovering = (): boolean => Date.now() < recoveringUntil;
    const expects = (session: string): boolean => roots.has(rootOf(session)) || recovering();
    return {
        judgeOf: async (session) => {
            let until = Date.now() + graceMs;
            for (;;) {
                const judge = judges.get(session);
                if (judge !== undefined) {
                    return judge;
                }
                if (expects(session)) {
                    await (recovering() ? within(news.promise, recoveringUntil - Date.now(), undefined) : news.promise);
                    until = Date.now() + graceMs;
                } else if (Date.now() < until) {
                    await within(news.promise, until - Date.now(), undefined);
                } else {
                    return undefined;
                }
            }
        },
        expects,
        waiting: () => roots.size > 0 || recovering(),
        expect: (more) => {
            for (const root of more) {
                roots.add(root);
            }
            recoveringUntil = Date.now() + RECOVERY_MOST_MS;
        },
        settle: (root) => {
            roots.delete(root);
            changed();
        },
        recovered: () => {
            recoveringUntil = 0;
            changed();
        },
        expected: () => [...roots],
        child: (session, parent) => void parents.set(session, parent),
        changed,
    };
};
