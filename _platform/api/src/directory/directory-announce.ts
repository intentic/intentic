import type { DirectoryAnnounceBody, DirectoryAnnounced } from "@intentic/api-contract/ingress";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { normalizeAddress, speaksS2s, verifyDirectoryCard, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import type { S2sDirectoryCard } from "@intentic/sandbox-contract/schemas/s2s-directory";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { searchColumnsOf } from "./directory-search.js";

/* WHETHER AN ANNOUNCED CARD MAY BE KEPT (directory.routes.ts), from what the announce carried and what the platform knows
 * of the announcing sandbox, and nothing fetched: the identity document verifies and speaks s2s/2, it is this sandbox's
 * (its id is the tunnel id, its host the address the daemon last checked in with), and the card verifies under it now.
 * Each refusal is in words the daemon shows its owner. */

export interface AnnouncingSandbox {
    readonly tunnelId: string;
    readonly daemonUrl: string | null;
}

export interface AnnounceRefusal {
    readonly status: ContentfulStatusCode;
    readonly error: string;
}

export const announceRefusal = (caller: AnnouncingSandbox, { card, identity }: DirectoryAnnounceBody, now: number): AnnounceRefusal | undefined => {
    const identityCheck = verifyIdentity(identity);
    if (!identityCheck.ok) {
        return { status: 400, error: `the identity document does not verify: ${identityCheck.reason}` };
    }
    if (!speaksS2s(identity)) {
        return { status: 400, error: `the identity document does not speak s2s/2, so it can sign no card` };
    }
    // The daemon names itself by its tunnel id, the connect token's public prefix (sandbox s2s/identity/identity-slice.ts).
    if (identity.sandbox !== caller.tunnelId) {
        return { status: 403, error: `the identity document is sandbox ${identity.sandbox}'s, not this sandbox's (${caller.tunnelId})` };
    }
    if (caller.daemonUrl === null) {
        return { status: 409, error: `this sandbox has not told the platform its address yet; it can be listed once it has checked in` };
    }
    const address = normalizeAddress(caller.daemonUrl) ?? caller.daemonUrl;
    if (normalizeAddress(identity.host) !== address) {
        return { status: 403, error: `the identity document's host ${identity.host} is not this sandbox's address as the platform knows it (${address})` };
    }
    const cardCheck = verifyDirectoryCard(card, identity, { now });
    return cardCheck.ok ? undefined : { status: 400, error: `the card does not verify against its identity document: ${cardCheck.reason}` };
};

// The listing as an announce leaves it: what the answer reads.
export interface KeptListing {
    readonly seq: number;
    readonly validUntil: Date;
    readonly hiddenAt: Date | null;
}

// What an announce answers once its card is kept, and the 409 for one the directory holds a later card than.
export const announcedOf = (row: KeptListing): DirectoryAnnounced => ({
    state: row.hiddenAt === null ? `listed` : `hidden`,
    seq: row.seq,
    validUntil: row.validUntil.getTime(),
});
export const staleCardError = (held: number, seq: number): string =>
    `stale card: the directory holds card ${held} and this one is ${seq}; sign one numbered ${held} or higher`;

/* A checked card into the sandbox's listing, unless the directory holds a later one (`stale`, its seq): an equal seq
 * replaces it, so a daemon that lost its answer may send the same card again. `listedAt` and any hiding are left as they
 * are: a new card is the same listing, and a hiding outlasts it. */
export const keepCard = async (
    prisma: PrismaClient,
    sandboxId: string,
    card: S2sDirectoryCard,
): Promise<{ readonly stale: number } | { readonly row: KeptListing }> => {
    const held = await prisma.directoryListing.findUnique({ where: { sandboxId }, select: { seq: true } });
    if (held !== null && card.seq < held.seq) {
        return { stale: held.seq };
    }
    const columns = {
        ...searchColumnsOf(card),
        seq: card.seq,
        // SAFETY: a card is JSON: it was parsed from a request body.
        card: card as Prisma.InputJsonValue,
        validUntil: new Date(card.validUntil),
    };
    const row = await prisma.directoryListing.upsert({
        where: { sandboxId },
        create: { sandboxId, ...columns },
        update: columns,
        select: { seq: true, validUntil: true, hiddenAt: true },
    });
    return { row };
};
