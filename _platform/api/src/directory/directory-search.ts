import type { DirectoryEntry } from "@intentic/api-contract/ingress";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { type S2sDirectoryCard, S2sDirectoryCardSchema } from "@intentic/sandbox-contract/schemas/s2s-directory";

/* WHAT A SEARCH FINDS (directory.routes.ts): cards current now, not hidden, not the asker's own, narrowed by every filter
 * it names. A query's words each have to be in the name, the description or among the keywords; the cards whose name
 * holds them all come first, then the rest, each part newest first. Every card answered is read through the schema
 * again, and a row that no longer reads as one is left out rather than failing the search.
 *
 * WITH NO WORDS it answers who there is to meet, not what is newest (2026-12-22). A card is announced again every day, so
 * "newest" was whoever announced last, and one owner's dozen sandboxes, the asker's own included, could be all of it. So:
 * no sandbox of the asker's owner, which pairs with theirs at once and is offered as such; one card per owner before
 * anyone's second; and people's own sandboxes in turn with the rest, so neither kind crowds the other out.
 *
 * WITH A KEY'S FINGERPRINT it answers that key's card, the asker's owner's included (2026-12-22): a contact is its key, and
 * a sandbox whose contact stopped answering at its address asks here where that key is now. */

// The most words of a query that narrow a search; the rest are ignored.
const QUERY_WORDS_MAX = 8;
// How many of each kind's most recently announced cards a search with no words chooses among.
const BROWSE_POOL = 200;

export interface DirectorySearchFilter {
    readonly query?: string | undefined;
    readonly keyword?: string | undefined;
    readonly lang?: string | undefined;
    readonly offer?: string | undefined;
    readonly fingerprint?: string | undefined;
    readonly limit: number;
}

/* The columns a search reads, from a card: keywords lowercased, and every language lowercased with its primary subtag
 * beside it, so `en` finds a card that lists `en-GB` and `en-GB` finds only `en-GB`. */
export const searchColumnsOf = (card: S2sDirectoryCard) => ({
    address: card.address,
    fingerprint: card.fingerprint,
    name: card.name,
    description: card.description,
    keywords: [...new Set(card.keywords.map((keyword) => keyword.toLowerCase()))],
    languages: [...new Set(card.languages.flatMap((tag) => [tag.toLowerCase(), tag.toLowerCase().split(`-`)[0] ?? ``]))],
    offers: [...new Set(card.offers)],
    personal: card.personal === true,
});

const wordsOf = (query: string | undefined): string[] =>
    [...new Set((query ?? ``).toLowerCase().split(/\s+/u).filter((word) => word !== ``))].slice(0, QUERY_WORDS_MAX);

const insensitive = (word: string) => ({ contains: word, mode: `insensitive` as const });

// The same rows, one per owner before anyone's second, otherwise in the order they came.
const spreadByOwner = <R extends { readonly sandbox: { readonly ownerId: string } }>(rows: readonly R[]): R[] => {
    const taken = new Map<string, number>();
    return rows
        .map((row) => {
            const round = taken.get(row.sandbox.ownerId) ?? 0;
            taken.set(row.sandbox.ownerId, round + 1);
            return { row, round };
        })
        .toSorted((a, b) => a.round - b.round)
        .map(({ row }) => row);
};

const inTurn = <R>(one: readonly R[], other: readonly R[]): R[] =>
    Array.from({ length: Math.max(one.length, other.length) }, (_, at) => [...one.slice(at, at + 1), ...other.slice(at, at + 1)]).flat();

const newestFirst: Prisma.DirectoryListingOrderByWithRelationInput[] = [{ updatedAt: `desc` }, { sandboxId: `asc` }];

// Who there is to meet, narrowed by `base`: chosen by owner and kind alone, then only the chosen cards read whole.
const browse = async (prisma: PrismaClient, base: readonly Prisma.DirectoryListingWhereInput[], caller: DirectoryCaller, limit: number) => {
    const pool = (personal: boolean) =>
        prisma.directoryListing.findMany({
            where: { AND: [...base, { personal }, { sandbox: { ownerId: { not: caller.ownerId } } }] },
            orderBy: newestFirst,
            take: BROWSE_POOL,
            select: { sandboxId: true, sandbox: { select: { ownerId: true } } },
        });
    const [people, rest] = await Promise.all([pool(true), pool(false)]);
    const chosen = inTurn(spreadByOwner(people), spreadByOwner(rest))
        .slice(0, limit)
        .map((row) => row.sandboxId);
    const cards = await prisma.directoryListing.findMany({
        where: { sandboxId: { in: chosen } },
        select: { sandboxId: true, card: true, listedAt: true },
    });
    const byId = new Map(cards.map((row) => [row.sandboxId, row]));
    return chosen.flatMap((id) => byId.get(id) ?? []);
};

/** Who is asking: its own card is never found, nor its owner's others by a search with no words and no key. */
export interface DirectoryCaller {
    readonly id: string;
    readonly ownerId: string;
}

export const searchDirectory = async (
    prisma: PrismaClient,
    caller: DirectoryCaller,
    filter: DirectorySearchFilter,
    now: Date,
): Promise<DirectoryEntry[]> => {
    const words = wordsOf(filter.query);
    const base: Prisma.DirectoryListingWhereInput[] = [
        { validUntil: { gt: now } },
        { hiddenAt: null },
        { sandboxId: { not: caller.id } },
        ...(filter.keyword === undefined ? [] : [{ keywords: { has: filter.keyword.toLowerCase() } }]),
        ...(filter.lang === undefined ? [] : [{ languages: { has: filter.lang.toLowerCase() } }]),
        ...(filter.offer === undefined ? [] : [{ offers: { has: filter.offer } }]),
        ...(filter.fingerprint === undefined ? [] : [{ fingerprint: filter.fingerprint }]),
        ...words.map((word) => ({ OR: [{ name: insensitive(word) }, { description: insensitive(word) }, { keywords: { has: word } }] })),
    ];
    const read = (where: Prisma.DirectoryListingWhereInput[], take: number) =>
        take <= 0
            ? Promise.resolve([])
            : prisma.directoryListing.findMany({
                  where: { AND: where },
                  orderBy: newestFirst,
                  take,
                  select: { card: true, listedAt: true },
              });
    let rows: Awaited<ReturnType<typeof read>>;
    if (words.length === 0 && filter.fingerprint !== undefined) {
        rows = await read(base, filter.limit);
    } else if (words.length === 0) {
        rows = await browse(prisma, base, caller, filter.limit);
    } else {
        const inName: Prisma.DirectoryListingWhereInput = { AND: words.map((word) => ({ name: insensitive(word) })) };
        const named = await read([...base, inName], filter.limit);
        rows = [...named, ...(await read([...base, { NOT: inName }], filter.limit - named.length))];
    }
    return rows.flatMap((row) => {
        const card = S2sDirectoryCardSchema.safeParse(row.card);
        return card.success ? [{ card: card.data, listedAt: row.listedAt.toISOString() }] : [];
    });
};
