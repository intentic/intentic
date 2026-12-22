import { z } from "zod";
import { S2sAddressSchema, S2sFingerprintV2Schema, S2sRefSchema, S2sSigV2Schema } from "./s2s-identity.js";

/* THE DIRECTORY: how a sandbox nobody has the address of yet is found. A
   sandbox that chooses to be listed signs a card about itself (who it is, what it is for, what it may grant a stranger
   who asks), serves it at GET /s2s/card, and announces it to the platform's directory. The directory indexes cards and
   answers searches; it can leave a card out or hide it, never write one, since every card is the sandbox's own signature
   and every reader checks it against the identity document served at the card's own address. Off by default. */

// How long one card may claim to be valid: a sandbox that stops announcing drops out of every directory by itself.
export const S2S_CARD_VALID_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const S2S_CARD_NAME_MAX = 120;
export const S2S_CARD_DESCRIPTION_MAX = 600;
export const S2S_CARD_KEYWORDS_MAX = 12;
export const S2S_CARD_KEYWORD_MAX = 40;
export const S2S_CARD_LANGUAGES_MAX = 8;
// What a listed sandbox says it may grant a stranger whose contact request it accepts: the grants a contact can hold
// (S2sGrantsSchema), less `operate` and `wake`, which nobody is offered by a listing.
export const S2S_CARD_OFFERS = ["message", "report", "task", "records"] as const;
export type S2sCardOffer = (typeof S2S_CARD_OFFERS)[number];

// No control characters: a keyword or a description is shown as it was written.
const PRINTABLE = /^[^\p{Cc}]*$/u;
const DESCRIPTION_TEXT = /^(?:[^\p{Cc}]|\n)*$/u;

export const S2sCardKeywordSchema = z
    .string()
    .trim()
    .min(1)
    .max(S2S_CARD_KEYWORD_MAX)
    .regex(PRINTABLE, "no control characters")
    .describe("A word or short phrase this sandbox is found by.");
export const S2sCardLanguageSchema = z
    .string()
    .max(35)
    .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u, "a BCP 47 language tag, e.g. `en` or `pt-BR`")
    .describe("A language it answers in, as a BCP 47 tag.");
export const S2sCardOfferSchema = z.enum(S2S_CARD_OFFERS);

const cardText = {
    name: z.string().trim().min(1).max(S2S_CARD_NAME_MAX).regex(PRINTABLE, "no control characters").describe("Its name, as it shows in a search."),
    description: z
        .string()
        .max(S2S_CARD_DESCRIPTION_MAX)
        .regex(DESCRIPTION_TEXT, "no control characters but line breaks")
        .describe("What it is for and what to ask it, in its own words."),
    keywords: z.array(S2sCardKeywordSchema).max(S2S_CARD_KEYWORDS_MAX).describe("What it is found by."),
    languages: z.array(S2sCardLanguageSchema).max(S2S_CARD_LANGUAGES_MAX).describe("The languages it answers in."),
    offers: z
        .array(S2sCardOfferSchema)
        .max(S2S_CARD_OFFERS.length)
        .describe("What it may grant a stranger whose contact request it accepts. A promise of nothing: every request still waits on its people."),
    // (2026-12-22) Optional on the card and in the listing alike: a card says it only when it is so, so every other card's
    // bytes stay what they were, and a sandbox from before the mark, whose listing answers none, is told from one that
    // answers `false`.
    personal: z
        .boolean()
        .optional()
        .describe("One person's own sandbox, which they run their life and social messages through, rather than a project's, a team's or a service's."),
};

const cardFields = {
    v: z.literal(1),
    type: z.literal("directory-card"),
    sandbox: z.string().min(1).max(100).describe("The sandbox's own id, as its identity document names it."),
    address: S2sAddressSchema.describe("Where to reach it: its host or an own domain its identity document lists."),
    fingerprint: S2sFingerprintV2Schema.describe("The key set that signed the card: the identity document's current one."),
    ...cardText,
    seq: z.number().int().nonnegative().describe("Counts up with every card this sandbox signs; a directory keeps the highest."),
    issuedAt: z.number().int().nonnegative().describe("When it was signed, in epoch milliseconds."),
    validUntil: z.number().int().nonnegative().describe("When it lapses, in epoch milliseconds: a week after issuedAt at most."),
    sig: S2sSigV2Schema.describe("The sandbox's hsig/1 signature over the canonical card without `sig`, under the domain `card`."),
};

// Loose, as an attestation is: a field a later build adds is kept, and signed over, rather than dropped.
export const S2sDirectoryCardSchema = z
    .looseObject(cardFields)
    .describe("A sandbox's signed word about itself for a directory: who it is, what it is for, and where to reach it.");
export type S2sDirectoryCard = z.infer<z.ZodObject<typeof cardFields>>;

/* THE LISTING, as Settings ▸ Messages edits it (GET and PUT /s2s/me/listing): whether this sandbox is listed (its
   Directory switch) and what its card says (its Profile's words, kept while unlisted). The name and the address come
   from the identity document, so they are not edited here. */

export const S2sListingSchema = z
    .object({
        listed: z.boolean().default(false).describe("Listed in the platform's directory, where anyone signed in to a sandbox can find it."),
        description: cardText.description.default(""),
        keywords: cardText.keywords.default([]),
        languages: cardText.languages.default([]),
        offers: cardText.offers.default(["message"]),
        personal: cardText.personal,
    })
    .describe("Whether this sandbox is listed in the directory, and what its card says.");
export type S2sListing = z.infer<typeof S2sListingSchema>;
export const S2sListingInputSchema = S2sListingSchema;
export type S2sListingInput = z.input<typeof S2sListingInputSchema>;

export const S2S_LISTING_STATES = ["off", "announcing", "listed", "hidden", "failed", "no-platform"] as const;
export const S2sListingViewSchema = z.object({
    listing: S2sListingSchema,
    card: S2sDirectoryCardSchema.nullable().describe("The card GET /s2s/card serves now; null while not listed."),
    directory: z
        .object({
            state: z
                .enum(S2S_LISTING_STATES)
                .describe(
                    "off: not listed. announcing: the directory has not answered yet. listed: it holds the current card. hidden: it took the card and does not show it. failed: the last announce was refused or could not reach it. no-platform: this sandbox has no platform to be listed on.",
                ),
            at: z.number().int().nonnegative().optional().describe("When the directory last answered, in epoch milliseconds."),
            error: z.string().max(500).optional().describe("Why the last announce did not land, in words."),
        })
        .describe("Where the listing stands with the directory."),
});
export type S2sListingView = z.infer<typeof S2sListingViewSchema>;

/* A SEARCH (GET /s2s/directory): the directory's cards, each checked here against the identity document its own
   address serves, before anyone is shown it. */

export const S2S_DIRECTORY_LIMIT_MAX = 20;
export const S2sDirectoryQuerySchema = z.object({
    q: z.string().trim().max(200).optional().describe("Words to find in a card's name, description or keywords."),
    keyword: S2sCardKeywordSchema.optional().describe("A keyword the card must carry."),
    lang: S2sCardLanguageSchema.optional().describe("A language the card must list."),
    offer: S2sCardOfferSchema.optional().describe("A grant the card must offer."),
    limit: z.coerce.number<number>().int().min(1).max(S2S_DIRECTORY_LIMIT_MAX).default(10),
});
export type S2sDirectoryQuery = z.infer<typeof S2sDirectoryQuerySchema>;

export const S2sDirectoryHitSchema = z.object({
    card: S2sDirectoryCardSchema,
    confirmed: z
        .boolean()
        .describe(
            "The card verifies under the identity document served at its own address now, and names that document's sandbox and current key. False only when the address did not answer (a sandbox asleep or offline): a card the address contradicts is never a hit.",
        ),
    problem: z.string().max(500).optional().describe("Why it is not confirmed, in words."),
    ownDomain: z.boolean().describe("Its address is an own domain whose TXT record names its key (trust level L1), not only a platform host."),
    vouches: z.number().int().nonnegative().describe("How many attestations its identity document carries that verify."),
    trustedVouches: z.number().int().nonnegative().describe("How many of those are from issuers this sandbox trusts."),
    contact: z
        .object({ id: S2sRefSchema, state: z.string().max(40) })
        .optional()
        .describe("This sandbox's contact at that address already, when it has one."),
});
export type S2sDirectoryHit = z.infer<typeof S2sDirectoryHitSchema>;

export const S2sDirectoryResultsSchema = z.object({
    hits: z.array(S2sDirectoryHitSchema),
    dropped: z
        .number()
        .int()
        .nonnegative()
        .describe("How many cards the directory answered that the identity at their own address contradicts (another key, another sandbox, a bad signature), left out."),
});
export type S2sDirectoryResults = z.infer<typeof S2sDirectoryResultsSchema>;
