import { S2S_LISTING_STATES, S2sDirectoryCardSchema, S2sListingSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import type { JsonFile } from "../../store/json-file.js";
import { openDocument } from "../../store/open-document.js";

// THE LISTING as this sandbox keeps it (docs/architecture/messages.md, "Discovery"): whether a person chose to list it in
// the platform's directory and what its card says, the card signed last and the count its `seq` came from, and where the
// listing stands with the directory: its last answer, when to announce (or withdraw) next, and how many tries in a row
// missed. On the history volume beside the contacts, out of every turn's reach: an agent that could edit it could list the
// sandbox, or say anything in its name.

const ListingFileSchema = z.object({
    listing: S2sListingSchema,
    // The last `seq` signed: the next card is one more, so a directory, which keeps the highest, always takes the newest.
    seq: z.number().int().nonnegative(),
    // The card GET /s2s/card serves: null while not listed.
    card: S2sDirectoryCardSchema.nullable(),
    // What of the identity document the card was signed from (its sandbox, name, host, domains and key): one that differs
    // signs a new card.
    basis: z.string().max(4000).optional(),
    directory: z.object({
        state: z.enum(S2S_LISTING_STATES),
        at: z.number().int().nonnegative().optional(),
        error: z.string().max(500).optional(),
    }),
    // The seq of the card the directory last took.
    announcedSeq: z.number().int().nonnegative().optional(),
    // When the next announce (or withdraw) is due, in epoch milliseconds: absent, at once.
    nextAt: z.number().int().nonnegative().optional(),
    // Tries in a row the platform could not be reached for: the backoff's exponent.
    misses: z.number().int().nonnegative().default(0),
    // The listing was turned off and the directory not yet told: retried until it is, or until the listing is on again.
    withdraw: z.boolean().default(false),
});
export type ListingFile = z.infer<typeof ListingFileSchema>;

export const s2sListingDocument = defineDocument({
    root: "history",
    path: "s2s/listing.json",
    // A card is signed by this sandbox's key and names its address: a copy elsewhere has neither, and is listed, or not, by
    // its own owner.
    portability: "identity",
    note: "List the sandbox again from Settings ▸ Messages ▸ Identity if you want it found: the new sandbox has a key of its own.",
    schema: ListingFileSchema,
});

const emptyListingFile = (): ListingFile => ({
    listing: S2sListingSchema.parse({}),
    seq: 0,
    card: null,
    directory: { state: "off" },
    misses: 0,
    withdraw: false,
});

export const openListingFile = (path: string): JsonFile<ListingFile> =>
    openDocument(s2sListingDocument, path, { fallback: emptyListingFile, onUnreadable: "refuse" });
