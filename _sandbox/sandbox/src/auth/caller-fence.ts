import { accessFence, type Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import type { Caller } from "./auth.js";

// Who is kept to which folders. Two readers ask it: a request, whose fence comes from the member row behind the bearer,
// and a turn, whose fence comes from the conversation it runs in. Both hold the folders themselves (`accessFolder`,
// sandbox-contract policy/fence-paths.ts).

/**
 * The folders this caller may touch. Undefined is the whole workspace: what an owner holds, what a caller with no
 * verified identity is (the owner's own tool: loopback, a panel), and what every member row naming no folder keeps.
 */
export const callerFence = (caller: Pick<Caller, "areas"> | undefined): Fence => accessFence(caller?.areas);

/**
 * The folders this caller may change by hand, inside what it may see. Undefined is the whole workspace (the owner, a
 * maintainer, a person editing everything they see across the whole of it); empty is nowhere. A caller with no edit
 * answer of its own edits where it sees, which is what every writer did before the two were told apart.
 */
export const callerEditFence = (caller: Pick<Caller, "areas" | "edits"> | undefined): Fence => {
    const edits = caller?.edits;
    if (edits === undefined || edits === "all") {
        return callerFence(caller);
    }
    return edits === "none" ? [] : accessFence(edits);
};

/** The folders a conversation may touch, from the fence it was born with. Undefined is the whole workspace. */
export const conversationFence = (entry: { readonly areas?: readonly string[] | undefined } | undefined): Fence => accessFence(entry?.areas);
