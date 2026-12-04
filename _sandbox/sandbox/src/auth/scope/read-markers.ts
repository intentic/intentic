import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Caller } from "../auth.js";
import { opt } from "../../opt.js";
import type { Social } from "../../conversations/registry/agents-store.js";

// WHOSE UNREAD BADGE IT IS. Everyone who opens a conversation has their own read marker, kept by the sandbox so it holds
// across their devices, and nobody else's open, nor anybody else's "mark all read", moves it.
//
// The record keeps three fields (agents-store.ts Social). `seenAt` is the sandbox owner's marker: until 2026-12-04 it was
// the one marker everybody shared, and the owner carries it on, so an older build after a rollback still reads the
// owner's badges right. `seenBy` is each member's and guest's own, by lowercased address. `seenBefore` is the shared
// marker as it stood when the first person-by-person write reached the conversation, frozen there: every member's until
// they open the conversation themselves, so an update lights no badge that was dark the moment before it. A
// conversation no person-by-person write has reached yet has no `seenBy`, and its `seenAt` is still everybody's.
//
// The wire keeps its shape: a card carries one `seenAt`, the caller's own, which fleet-scope.ts framedSummary puts
// there for each reader. The registry's cards carry every marker until then, and are never sent as they stand.

/** The read markers a conversation's record keeps, and its card carries until it is framed for somebody. */
export interface ReadMarks {
    readonly seenAt?: number | undefined;
    readonly seenBy?: Readonly<Record<string, number>> | undefined;
    readonly seenBefore?: number | undefined;
}

/** A card as the registry builds it: the wire's summary with every reader's marker beside the owner's `seenAt`. */
export type MarkedSummary = AgentSummary & ReadMarks;

/**
 * Whose marker a request reads and moves: the sandbox's owner, or one member or guest by their lowercased address. A
 * request with no verified identity is the owner's own tools (a panel, a program's token, the loopback port, a sandbox
 * nobody signs in to), the same person fleet-scope.ts shows everything to.
 */
export type Reader = { readonly owner: true } | { readonly email: string };

export const OWNER_READER: Reader = { owner: true };

export const readerOf = (caller: Caller | undefined): Reader =>
    caller === undefined || caller.tier === "owner" ? OWNER_READER : { email: caller.email.toLowerCase() };

/** When this reader last opened it: newer activity than this is what makes it unread for them. */
export const seenAtOf = (marks: ReadMarks, reader: Reader): number | undefined => {
    if ("owner" in reader || marks.seenBy === undefined) {
        return marks.seenAt;
    }
    return marks.seenBy[reader.email] ?? marks.seenBefore;
};

/** The record's people with this reader's marker stamped at `now`, the shared one frozen first if nobody's own was yet. */
export const markedSeen = (social: Social, reader: Reader, now: number): Social => {
    const held: Social = social.seenBy === undefined ? { ...social, seenBy: {}, ...opt("seenBefore", social.seenAt) } : social;
    return "owner" in reader ? { ...held, seenAt: now } : { ...held, seenBy: { ...held.seenBy, [reader.email]: now } };
};

/**
 * The card as this caller is shown it: `seenAt` is their own marker, and nobody else's crosses the wire. The card itself
 * when no person-by-person marker was ever written to it, since its `seenAt` is then everybody's.
 */
export const ownSeen = (caller: Caller | undefined, summary: MarkedSummary): AgentSummary => {
    if (summary.seenBy === undefined && summary.seenBefore === undefined) {
        return summary;
    }
    const { seenAt: _owners, seenBy: _members, seenBefore: _frozen, ...card } = summary;
    return { ...card, ...opt("seenAt", seenAtOf(summary, readerOf(caller))) };
};
