import type { Actor, KeyActor } from "./actor.js";
import type { Caller } from "./auth.js";

/* Every authenticated long-lived transport whose authorization was decided only when it opened. */

// A member, or an API key: a program has no member identity, so its key's id is what its transports are held under.
type ConnectionHolder = Caller | KeyActor;

/** Who holds a request's transport; undefined for the owner's own tools, whose access nobody narrows. */
export const holderOf = (actor: Actor): ConnectionHolder | undefined =>
    actor.kind === "person" ? actor.reach : actor.kind === "key" ? actor : undefined;

export interface AuthConnections {
    // Undefined is held open by nobody a revocation could name, and is not kept.
    readonly register: (holder: ConnectionHolder | undefined, close: () => void) => () => void;
    // No email means the sandbox-wide kill switch, control tokens' transports included. An email closes that member's
    // live transports, and with them every bot's: a bot acts for a member, whose access just moved.
    readonly revoke: (email?: string) => void;
    // Closes one control token's live transports once it is revoked; until then only its next request was refused.
    readonly revokeControl: (id: string) => void;
    // Closes the live transports of every key that acts as a bot, once a bot or the shared access of one changed: what a
    // stream leaves out is decided as it opens, so it reopens under what the bot may see now.
    readonly revokeBots: () => void;
    // Hears every revocation, lowercased, for transports held outside this process (netd's terminals). A token's own
    // revocation is not heard: netd's terminals are opened by members only.
    readonly onRevoke: (listener: (email: string | undefined) => void) => () => void;
}

// One key space for both holders, prefixed so an email can never read as a token id.
const keyOf = (holder: ConnectionHolder): string => ("kind" in holder ? `control:${holder.id}` : `member:${holder.email.toLowerCase()}`);

export const createAuthConnections = (): AuthConnections => {
    let nextId = 0;
    const live = new Map<number, { readonly key: string; readonly bot: boolean; readonly close: () => void }>();
    const listeners = new Set<(email: string | undefined) => void>();
    const closeWhere = (revoked: (connection: { readonly key: string; readonly bot: boolean }) => boolean): void => {
        for (const [id, connection] of live) {
            if (!revoked(connection)) {
                continue;
            }
            // Remove first: close() normally re-enters through the transport's cleanup callback.
            live.delete(id);
            connection.close();
        }
    };
    return {
        register: (holder, close) => {
            if (holder === undefined) {
                return () => undefined;
            }
            const id = nextId;
            nextId += 1;
            live.set(id, { key: keyOf(holder), bot: "kind" in holder && holder.runAs !== undefined, close });
            return () => live.delete(id);
        },
        revoke: (email) => {
            const target = email?.toLowerCase();
            closeWhere(({ key, bot }) => target === undefined || bot || key === `member:${target}`);
            for (const listener of listeners) {
                listener(target);
            }
        },
        revokeControl: (id) => closeWhere(({ key }) => key === `control:${id}`),
        revokeBots: () => closeWhere(({ bot }) => bot),
        onRevoke: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
};
