import { createHmac } from "node:crypto";
import type { Logger } from "pino";
import type { CopyKind, CopyListing, ListedItem } from "../kind.js";

// What a sandbox has that can be copied, over every kind it knows: the same walk at both ends (source/, target/plan.ts).

export interface Found {
    readonly kind: CopyKind;
    readonly item: ListedItem;
}

export interface Inventory {
    readonly list: (listing: CopyListing) => Promise<ReadonlyMap<string, Found>>;
    readonly children: (id: string, listing: CopyListing) => Promise<ReadonlyMap<string, Found>>;
    readonly kindOf: (id: string) => CopyKind | undefined;
    // Its place in the order things are put in place: what others rest on first.
    readonly rankOf: (id: string) => number;
}

/** A keyed digest under an offer's salt: equal at both ends for equal things, and worthless to anyone without the salt. */
export const listingUnder = (salt: Uint8Array, signal: AbortSignal): CopyListing => ({
    signal,
    fingerprint: (...parts) => {
        const digest = createHmac("sha256", salt);
        for (const part of parts) {
            const bytes = typeof part === "string" ? Buffer.from(part) : part;
            // Each part's length first, so two parts never read as one.
            const length = Buffer.alloc(8);
            length.writeUIntBE(bytes.length, 2, 6);
            digest.update(length).update(bytes);
        }
        return digest.digest("base64url").slice(0, 27);
    },
});

export const inventoryOf = (kinds: readonly CopyKind[], logger: Pick<Logger, "warn">): Inventory => {
    const byName = new Map<string, CopyKind>(kinds.map((kind) => [kind.kind, kind]));
    const nameOf = (id: string): string => id.slice(0, Math.max(id.indexOf(":"), 0));
    const kindOf = (id: string): CopyKind | undefined => byName.get(nameOf(id));
    const foundIn = (kind: CopyKind, items: readonly ListedItem[]): (readonly [string, Found])[] =>
        items.filter((item) => nameOf(item.id) === kind.kind).map((item) => [item.id, { kind, item }] as const);
    return {
        kindOf,
        rankOf: (id) => kinds.findIndex((kind) => kind.kind === nameOf(id)),
        list: async (listing) => {
            const listed = await Promise.all(
                kinds.map(async (kind) => {
                    try {
                        return foundIn(kind, await kind.list(listing));
                    } catch (error) {
                        // One store that does not read costs its own kind, never the rest.
                        logger.warn({ err: error, kind: kind.kind }, "copies: listing a kind failed");
                        return [];
                    }
                }),
            );
            return new Map(listed.flat());
        },
        children: async (id, listing) => {
            const kind = kindOf(id);
            return kind?.children === undefined ? new Map() : new Map(foundIn(kind, await kind.children(id, listing)));
        },
    };
};
