import type { DirectoryEntry } from "@intentic/api-contract/ingress";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { type S2sDirectoryCard, S2sDirectoryCardSchema } from "@intentic/sandbox-contract/schemas/s2s-directory";

/* WHAT A SEARCH FINDS (directory.routes.ts): cards current now, not hidden, not the asker's own, narrowed by every filter
 * it names. A query's words each have to be in the name, the description or among the keywords; the cards whose name
 * holds them all come first, then the rest, each part newest first. Every card answered is read through the schema
 * again, and a row that no longer reads as one is left out rather than failing the search. */

// The most words of a query that narrow a search; the rest are ignored.
const QUERY_WORDS_MAX = 8;

export interface DirectorySearchFilter {
    readonly query?: string | undefined;
    readonly keyword?: string | undefined;
    readonly lang?: string | undefined;
    readonly offer?: string | undefined;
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
});

const wordsOf = (query: string | undefined): string[] =>
    [...new Set((query ?? ``).toLowerCase().split(/\s+/u).filter((word) => word !== ``))].slice(0, QUERY_WORDS_MAX);

const insensitive = (word: string) => ({ contains: word, mode: `insensitive` as const });

export const searchDirectory = async (
    prisma: PrismaClient,
    callerId: string,
    filter: DirectorySearchFilter,
    now: Date,
): Promise<DirectoryEntry[]> => {
    const words = wordsOf(filter.query);
    const base: Prisma.DirectoryListingWhereInput[] = [
        { validUntil: { gt: now } },
        { hiddenAt: null },
        { sandboxId: { not: callerId } },
        ...(filter.keyword === undefined ? [] : [{ keywords: { has: filter.keyword.toLowerCase() } }]),
        ...(filter.lang === undefined ? [] : [{ languages: { has: filter.lang.toLowerCase() } }]),
        ...(filter.offer === undefined ? [] : [{ offers: { has: filter.offer } }]),
        ...words.map((word) => ({ OR: [{ name: insensitive(word) }, { description: insensitive(word) }, { keywords: { has: word } }] })),
    ];
    const read = (where: Prisma.DirectoryListingWhereInput[], take: number) =>
        take <= 0
            ? Promise.resolve([])
            : prisma.directoryListing.findMany({
                  where: { AND: where },
                  orderBy: [{ updatedAt: `desc` }, { sandboxId: `asc` }],
                  take,
                  select: { card: true, listedAt: true },
              });
    let rows: Awaited<ReturnType<typeof read>>;
    if (words.length === 0) {
        rows = await read(base, filter.limit);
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
