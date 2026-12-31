import type { IngressBody } from "@intentic/api-contract/ingress";
import { Prisma } from "@intentic/prisma";
import type { DaemonHybridToken } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token-names";
import { ANNOUNCED_DOMAIN } from "../domain/sandbox-domain.js";
import type { CopiesState } from "./announce-copies.js";

/* WHAT AN ACCEPTED ANNOUNCE WRITES ON ITS SANDBOX'S ROW (app.ts, the announce route). Where the daemon answers, which
 * build it is (null for one too old to say, so the row never keeps a stale one), and that it was here now. The refusal
 * record clears, since a stored refusal must describe a live disagreement, and so does the removal tombstone, for the
 * same reason: this sandbox is plainly here, whatever was deleted on some machine before. A box set up again on the
 * same token heals its own record. Two moments are written once and never again: the first announce, and (2026-11-26)
 * the first turn a person started that finished without failing, from the first announce that names one. That one is
 * never dated later than the announce that brought it, so a daemon whose clock runs ahead of ours cannot place an
 * activation in the future, and never moved once written. (2026-12-01) The version-2 tokens the daemon verifies are
 * written from every announce, an empty list for a daemon that names none, so a daemon rolled back to a release without
 * them is handed version 1 again from its first announce. */

// What the announce route reads of the row, which also holds reports and other JSON it has no use for.
export const ANNOUNCE_COLUMNS = {
    id: true,
    name: true,
    image: true,
    setupPayload: true,
    daemonUrl: true,
    seenInstances: true,
    duplicateSince: true,
    firstAnnouncedAt: true,
    firstTurnAt: true,
    activeHost: true,
    activeEpoch: true,
    secondHost: true,
    secondDroppedAt: true,
    hosted: { select: { id: true } },
    ownDomain: ANNOUNCED_DOMAIN,
} satisfies Prisma.SandboxSelect;

// The row as the announce read it: the two moments, null until written.
export interface AnnouncedRow {
    readonly firstAnnouncedAt: Date | null;
    readonly firstTurnAt: Date | null;
}

// What this announce said and established: the copies are absent for a daemon too old to name which copy it is.
export interface AnnounceHeard {
    readonly daemonUrl: string;
    readonly version: string | null;
    readonly firstTurnAt: number | undefined;
    readonly copies: CopiesState | undefined;
    readonly tokens: readonly DaemonHybridToken[] | undefined;
    // Whether it answers at a domain of its owner's when told one (2026-12-24).
    readonly ownDomains: boolean;
}

// The version as the route read it, since one that is no version is said in its log.
export const heardOf = (
    body: Pick<IngressBody<`announce`>, `daemonUrl` | `firstTurnAt` | `tokens` | `ownDomains`>,
    version: string | null,
    copies: CopiesState | undefined,
): AnnounceHeard => ({
    daemonUrl: body.daemonUrl,
    version,
    firstTurnAt: body.firstTurnAt,
    copies,
    tokens: body.tokens,
    ownDomains: body.ownDomains === true,
});

export const announcedRow = (row: AnnouncedRow, heard: AnnounceHeard, now: Date): Prisma.SandboxUpdateManyMutationInput => {
    const data: Prisma.SandboxUpdateManyMutationInput = {
        daemonUrl: heard.daemonUrl,
        daemonVersion: heard.version,
        daemonTokens: [...(heard.tokens ?? [])],
        answersOwnDomains: heard.ownDomains,
        lastSeenAt: now,
        announceRefusal: Prisma.DbNull,
        removedAt: null,
        removedBy: null,
    };
    if (row.firstAnnouncedAt === null) {
        data.firstAnnouncedAt = now;
    }
    if (row.firstTurnAt === null && heard.firstTurnAt !== undefined) {
        data.firstTurnAt = new Date(Math.min(heard.firstTurnAt, now.getTime()));
    }
    if (heard.copies !== undefined) {
        data.seenInstances = [...heard.copies.seen];
        data.duplicateSince = heard.copies.duplicateSince;
    }
    return data;
};
