import { parentOfActor } from "../../auth/principal.js";
import { opt } from "../../opt.js";
import type { PersistedAgent } from "../registry/agents-store.js";

// A CONVERSATION KEPT SEPARATE: its own answer to landing is no (`postures.autoLand` false), so what it finishes waits on
// its branch in a sandbox that lands everything else, a hands-off one above all. The hold covers what comes of it too. A
// subagent's work normally rides in its parent's one land, but goes to the main tree by itself once that parent is
// archived or works on a runner (land-target.ts); a fork carries its source's unlanded files. Only a hold passes on: a
// conversation told to land by itself says nothing about another's work.

type Entry = Pick<PersistedAgent, "postures" | "identity">;

// Further up than any nesting the sandbox allows (SUBAGENT_DEPTH), so a loop in the records cannot hold a land.
const MAX_HOPS = 16;

/**
 * Whether a conversation's work is held by its own answer, else by the nearest answer up the conversations that started
 * it. Read at each land, so a hold set or lifted on a parent reaches the subagents it already has. A home's answer is
 * nobody's to give (turn-landing.ts homeOverride), so it holds nothing under it.
 */
export const keptSeparate = (entry: Entry | undefined, entryOf: (id: string) => Entry | undefined): boolean => {
    let current = entry;
    for (let hop = 0; current !== undefined && current.identity.home !== true && hop < MAX_HOPS; hop += 1) {
        if (current.postures.autoLand !== undefined) {
            return !current.postures.autoLand;
        }
        const parent = parentOfActor(current.identity.startedBy);
        current = parent === undefined ? undefined : entryOf(parent);
    }
    return false;
};

/**
 * The answers a conversation opens with: its opening turn's, and, for a fork that gave none, a hold on what it was cut
 * from and the AI accounts that kept off, since a fork goes on with the same work.
 */
export const openingPostures = (
    turn: { readonly postures?: PersistedAgent["postures"] | undefined; readonly forkedFrom?: { readonly conversationId: string } | undefined },
    entryOf: (id: string) => Entry | undefined,
): PersistedAgent["postures"] => {
    const source = turn.forkedFrom === undefined ? undefined : entryOf(turn.forkedFrom.conversationId);
    return { ...(keptSeparate(source, entryOf) ? { autoLand: false } : {}), ...opt("avoidAccounts", source?.postures.avoidAccounts), ...turn.postures };
};
