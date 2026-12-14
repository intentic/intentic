import { S2S_LISTED_ON_STATES, S2sListingPlatformSchema } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { z } from "zod";
import { defineDocument } from "../../store/evolution/documents.js";
import type { JsonFile } from "../../store/json-file.js";
import { openDocument } from "../../store/open-document.js";

// THE PLATFORMS THIS SANDBOX IS LISTED ON BESIDES ITS HOME, as it keeps them (sandbox-contract schemas/s2s-listing.ts):
// each one a person here let list it, by the consent its editor asked for, and where this sandbox's card stands there:
// its last answer, the card last sent, when to announce (or withdraw) next and how many tries in a row missed. On the
// history volume beside the listing, out of every turn's reach: an agent that could edit it could send the card where
// nobody chose to.

const ListedOnRowSchema = z.object({
    platform: S2sListingPlatformSchema,
    addedAt: z.number().int().nonnegative(),
    // When a consent for it was last signed: until that consent lapses, a 404 is the platform not having pinned this
    // identity yet, and is retried as soon as an unreachable one would be.
    consentAt: z.number().int().nonnegative().optional(),
    // What the platforms view shows; `withdrawing` once a person removed it here, until its withdraw lands.
    state: z.enum(S2S_LISTED_ON_STATES),
    at: z.number().int().nonnegative().optional(),
    error: z.string().max(500).optional(),
    // The seq of the card last sent there, taken or not: a card with another seq goes at once.
    seq: z.number().int().nonnegative().optional(),
    // A card of this sandbox's may be held there: an announce went out since the last withdraw it heard. A platform
    // removed here while none is goes at once, with nothing to tell it.
    holds: z.boolean().default(false),
    // When the next announce (or withdraw) is due, in epoch milliseconds: absent, at once.
    nextAt: z.number().int().nonnegative().optional(),
    // Tries in a row the platform could not be reached for: the backoff's exponent.
    misses: z.number().int().nonnegative().default(0),
});
export type ListedOnRow = z.infer<typeof ListedOnRowSchema>;

const ListedOnFileSchema = z.object({
    // Oldest first: a platform is added at the end.
    platforms: z.array(ListedOnRowSchema).max(100),
});
export type ListedOnFile = z.infer<typeof ListedOnFileSchema>;

export const s2sListedOnDocument = defineDocument({
    root: "history",
    path: "s2s/listed-on.json",
    // Each platform pinned this sandbox's key to its row: a copy elsewhere has another key, and is listed, or not, by its
    // own owner.
    portability: "identity",
    note: "Attach the sandbox again on each other platform it should be listed on: the new sandbox has a key of its own.",
    schema: ListedOnFileSchema,
});

export const openListedOnFile = (path: string): JsonFile<ListedOnFile> =>
    openDocument(s2sListedOnDocument, path, { fallback: () => ({ platforms: [] }), onUnreadable: "refuse" });
