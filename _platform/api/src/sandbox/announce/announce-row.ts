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
 * activation in the future, and never moved once written. (2027-01-01) The two steps before it, a model connected and a
 * message sent, are written by the same rule. (2026-12-01) The version-2 tokens the daemon verifies are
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
    firstModelAt: true,
    firstMessageAt: true,
    activeHost: true,
    activeEpoch: true,
    secondHost: true,
    secondDroppedAt: true,
    hosted: { select: { id: true } },
    ownDomain: ANNOUNCED_DOMAIN,
} satisfies Prisma.SandboxSelect;

// The moments a daemon records once and names on every announce since, each a column of its own.
const DAEMON_MOMENTS = [`firstTurnAt`, `firstModelAt`, `firstMessageAt`] as const;
type DaemonMoment = (typeof DAEMON_MOMENTS)[number];

// The row as the announce read it: the moments, null until written.
export type AnnouncedRow = { readonly [K in `firstAnnouncedAt` | DaemonMoment]: Date | null };

// What this announce said and established: the copies are absent for a daemon too old to name which copy it is.
export interface AnnounceHeard {
    readonly daemonUrl: string;
    readonly version: string | null;
    readonly moments: { readonly [K in DaemonMoment]: number | undefined };
    // Whether it records the steps before the first turn (2027-01-01).
    readonly saysSteps: boolean;
    readonly copies: CopiesState | undefined;
    readonly tokens: readonly DaemonHybridToken[] | undefined;
    // Whether it answers at a domain of its owner's when told one (2026-12-24).
    readonly ownDomains: boolean;
}

// The version as the route read it, since one that is no version is said in its log.
export const heardOf = (
    body: Pick<IngressBody<`announce`>, `daemonUrl` | DaemonMoment | `saysSteps` | `tokens` | `ownDomains`>,
    version: string | null,
    copies: CopiesState | undefined,
): AnnounceHeard => ({
    daemonUrl: body.daemonUrl,
    version,
    moments: { firstTurnAt: body.firstTurnAt, firstModelAt: body.firstModelAt, firstMessageAt: body.firstMessageAt },
    saysSteps: body.saysSteps === true,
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
        saysSteps: heard.saysSteps,
        lastSeenAt: now,
        announceRefusal: Prisma.DbNull,
        removedAt: null,
        removedBy: null,
    };
    if (row.firstAnnouncedAt === null) {
        data.firstAnnouncedAt = now;
    }
    for (const moment of DAEMON_MOMENTS) {
        const at = heard.moments[moment];
        if (row[moment] === null && at !== undefined) {
            data[moment] = new Date(Math.min(at, now.getTime()));
        }
    }
    if (heard.copies !== undefined) {
        data.seenInstances = [...heard.copies.seen];
        data.duplicateSince = heard.copies.duplicateSince;
    }
    return data;
};
