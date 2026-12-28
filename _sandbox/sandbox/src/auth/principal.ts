import type { SessionOwner } from "@intentic/sandbox-contract/schemas/agents";
import type { Actor } from "./actor.js";
import type { Caller } from "./auth.js";

/* WHO ASKED FOR A TURN, as the daemon verified it, never as the client said it (TurnInput, seams/turn-starter.ts). */

// The one-line name a request signs its work with: a member's email, else a key's label, prefixed so a key labeled like an
// email can't read as the person. Undefined for the owner's own tools, which name a process and not a party.
export const signerOf = (actor: Actor): string | undefined =>
    actor.kind === "person" ? actor.reach.email : actor.kind === "key" ? `token:${actor.label}` : undefined;

// A signed-in member owns what they start; a program (an API key) owns nothing, so its conversations stay claimable.
export const ownerOf = (identity: Caller | undefined): Pick<SessionOwner, "email" | "name"> | undefined =>
    identity === undefined ? undefined : { email: identity.email, ...(identity.name !== undefined ? { name: identity.name } : {}) };

// The service a turn acts as, from the key that asked for it: one minted with a bot. Never from a body.
export const runAsOf = (actor: Actor): string | undefined => (actor.kind === "key" ? actor.runAs : undefined);

// A child's starter names its parent conversation, prefixed like a token's so an id can never read as a person.
const CHILD_PREFIX = "agent:";
export const childActor = (parentConversationId: string): string => `${CHILD_PREFIX}${parentConversationId}`;
export const parentOfActor = (actor: string | undefined): string | undefined =>
    actor !== undefined && actor.startsWith(CHILD_PREFIX) && actor.length > CHILD_PREFIX.length ? actor.slice(CHILD_PREFIX.length) : undefined;

// How far up the `startedBy` links a family is walked. Nesting is capped far below this; it only stops a corrupt
// registry's loop.
const FAMILY_WALK = 32;

// The conversation a family of spawned agents grew from: up the `startedBy` links (a conversation's starter, by id) to
// the one a person, a program, a link or the sandbox opened. A conversation nobody spawned is its own root.
export const familyRootOf = (startedBy: (conversationId: string) => string | undefined, conversationId: string): string => {
    let at = conversationId;
    for (let step = 0; step < FAMILY_WALK; step += 1) {
        const parent = parentOfActor(startedBy(at));
        if (parent === undefined) {
            return at;
        }
        at = parent;
    }
    return at;
};

// Who supervises a conversation another one started: the parent that spawned it, or for a review or test an agent opened
// on its own subagent's work (FreshSession.by), that agent, which the session reports to while it hangs under the work it
// judges. Undefined for a conversation of its own, and for a session a person opened.
export const supervisorOf = (identity: {
    readonly startedBy?: string | undefined;
    readonly fresh?: { readonly by?: string | undefined } | undefined;
}): string | undefined => (identity.fresh === undefined ? parentOfActor(identity.startedBy) : identity.fresh.by);
