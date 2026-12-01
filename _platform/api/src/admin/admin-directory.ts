import type { AdminActionResult, AdminDirectoryList } from "@intentic/api-contract";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { S2sDirectoryCardSchema } from "@intentic/sandbox-contract/schemas/s2s-directory";

/* THE DIRECTORY'S MODERATION (api directory/): every listing with its sandbox and owner, and the one thing an operator
 * may do to a card, hide it from every search or show it again. The card is never edited: it is the sandbox's own
 * signature, and a hiding is kept on the listing beside it, so a re-announce keeps it hidden. */

export interface AdminDirectoryInput {
    readonly query?: string | undefined;
    readonly state: `all` | `listed` | `hidden` | `lapsed`;
    readonly limit: number;
}

const stateWhere = (state: AdminDirectoryInput[`state`], now: Date): Prisma.DirectoryListingWhereInput => {
    switch (state) {
        case `listed`:
            return { hiddenAt: null, validUntil: { gt: now } };
        case `hidden`:
            return { hiddenAt: { not: null } };
        case `lapsed`:
            return { validUntil: { lte: now } };
        default:
            return {};
    }
};

export const adminDirectory = async (prisma: PrismaClient, input: AdminDirectoryInput, now = new Date()): Promise<AdminDirectoryList> => {
    const query = input.query?.trim() ?? ``;
    const matching: Prisma.DirectoryListingWhereInput =
        query === ``
            ? {}
            : {
                  OR: [
                      { name: { contains: query, mode: `insensitive` } },
                      { address: { contains: query, mode: `insensitive` } },
                      { sandbox: { owner: { email: { contains: query, mode: `insensitive` } } } },
                  ],
              };
    const where: Prisma.DirectoryListingWhereInput = { AND: [stateWhere(input.state, now), matching] };
    const [rows, total] = await Promise.all([
        prisma.directoryListing.findMany({
            where,
            orderBy: [{ updatedAt: `desc` }, { sandboxId: `asc` }],
            take: input.limit,
            include: { sandbox: { select: { name: true, owner: { select: { email: true } } } } },
        }),
        prisma.directoryListing.count({ where }),
    ]);
    return {
        listings: rows.map((row) => {
            // The languages as the card wrote them; the column holds the search's lowercased spelling.
            const card = S2sDirectoryCardSchema.safeParse(row.card);
            return {
                sandboxId: row.sandboxId,
                sandboxName: row.sandbox.name,
                ownerEmail: row.sandbox.owner.email,
                address: row.address,
                name: row.name,
                description: row.description,
                keywords: card.success ? card.data.keywords : row.keywords,
                languages: card.success ? card.data.languages : row.languages,
                offers: row.offers,
                seq: row.seq,
                listedAt: row.listedAt.toISOString(),
                updatedAt: row.updatedAt.toISOString(),
                validUntil: row.validUntil.toISOString(),
                lapsed: row.validUntil.getTime() <= now.getTime(),
                hiddenAt: row.hiddenAt?.toISOString() ?? null,
                hiddenReason: row.hiddenReason,
            };
        }),
        total,
    };
};

// Hides a listing (with the reason) or shows it again; a listing already in that state is left as it is.
export const setDirectoryHidden = async (
    prisma: PrismaClient,
    sandboxId: string,
    hide: { readonly reason: string } | undefined,
    now = new Date(),
): Promise<AdminActionResult> => {
    const held = await prisma.directoryListing.findUnique({ where: { sandboxId }, select: { name: true, hiddenAt: true } });
    if (held === null) {
        return { ok: false, message: `Sandbox ${sandboxId} has no card in the directory.` };
    }
    if (hide === undefined) {
        await prisma.directoryListing.update({ where: { sandboxId }, data: { hiddenAt: null, hiddenReason: null } });
        return { ok: true, message: `${held.name} shows in directory searches again.` };
    }
    await prisma.directoryListing.update({ where: { sandboxId }, data: { hiddenAt: held.hiddenAt ?? now, hiddenReason: hide.reason } });
    return { ok: true, message: `${held.name} is hidden from every directory search; its re-announces stay hidden until it is shown again.` };
};
