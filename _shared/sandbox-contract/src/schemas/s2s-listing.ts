import { z } from "zod";
import { S2sFingerprintV2Schema, S2sSigV2Schema, SandboxIdentityV2Schema } from "./s2s-identity.js";

/* LISTED ON ANOTHER PLATFORM (2026-12-14). A sandbox has one home platform: the one whose connect token it holds, which
   signed its edge grant, gave it its id and address, and whose word it takes for email sign-in. It may also be listed on
   other platforms, so their editors list it for its people and their directories find it, while it stays home where it
   is (a sandbox developing the platform against a local one, and seen from app.intentic.dev; a self-hosted platform's
   sandbox found by intentic.dev's directory).

   A listing platform holds no secret of the sandbox's, and the sandbox trusts nothing it signs. The owner attaches the
   sandbox there by its address, as any sandbox that runs behind a domain of its own is attached, and the sandbox signs,
   under its own s2s key, that this account on this platform may list it (a `consent`). The platform pins the identity
   that signed it to the row, and from then on takes the sandbox's directory card with no connect token: the card and
   the identity document it verifies against are the whole credential, held to the pinned key, the row's address and
   the document's own rotation. Leaving is the same key's signed `withdraw`.

   These shapes are kept out of `schemas/s2s` and `@intentic/sandbox-contract/s2s`, which extensions import
   (extension-api's EXTENSION_WIRE): nothing here is an extension's to use. */

// How long a listing statement holds: made while the editor attaches the sandbox, or as the daemon withdraws it, and
// spent at once, so a statement read off the wire is worth little to anyone who replays it.
export const S2S_LISTING_STATEMENT_VALID_MAX_MS = 10 * 60 * 1000;

export const S2S_LISTING_ACTS = ["consent", "withdraw"] as const;
export type S2sListingAct = (typeof S2S_LISTING_ACTS)[number];

/** A platform as a listing names it: the origin of its api (`https://api.intentic.dev`), or undefined for anything else. */
export const listingPlatformOf = (raw: string): string | undefined => {
    if (!URL.canParse(raw.trim())) {
        return undefined;
    }
    const url = new URL(raw.trim());
    return url.protocol === "https:" && url.username === "" && url.password === "" ? url.origin : undefined;
};

export const S2sListingPlatformSchema = z
    .string()
    .max(255)
    .refine((value) => listingPlatformOf(value) === value, "an https origin, with no path: `https://api.example.com`")
    .describe("A platform's api, by its origin.");
export type S2sListingPlatform = z.infer<typeof S2sListingPlatformSchema>;

const statementFields = {
    v: z.literal(1),
    type: z.literal("listing"),
    act: z.enum(S2S_LISTING_ACTS).describe("consent: this sandbox may be listed there, under `account`. withdraw: drop its card there."),
    sandbox: z.string().min(1).max(100).describe("The sandbox's own id, as its identity document names it."),
    fingerprint: S2sFingerprintV2Schema.describe("The key set that signed it: the identity document's current one."),
    platform: S2sListingPlatformSchema.describe("The platform it is for, and no other."),
    account: z
        .string()
        .trim()
        .min(3)
        .max(320)
        .optional()
        .describe("A consent's account there: the email of the person whose session asked this sandbox for it."),
    issuedAt: z.number().int().nonnegative().describe("When it was signed, in epoch milliseconds."),
    validUntil: z.number().int().nonnegative().describe("When it lapses, in epoch milliseconds: ten minutes after issuedAt at most."),
    sig: S2sSigV2Schema.describe("The sandbox's hsig/1 signature over the canonical statement without `sig`, under the domain `listing`."),
};

// Loose, as a card is: a field a later build adds is kept, and signed over, rather than dropped.
export const S2sListingStatementSchema = z
    .looseObject(statementFields)
    .describe("A sandbox's signed word to one platform other than its home: list me under this account, or drop my card.");
export type S2sListingStatement = z.infer<z.ZodObject<typeof statementFields>>;

/* THE DAEMON'S SIDE (contracts/directory.contract.ts, `/s2s/me/listing/platforms`): the platforms this sandbox is listed
   on besides its home, each with where its card stands there, and the consent an editor on one of them asks for while it
   attaches the sandbox, which also adds that platform here. */

// POST /s2s/me/listing/platforms: the platform the asking editor is served by.
export const S2sListingPlatformInputSchema = z.object({ platform: S2sListingPlatformSchema });
export type S2sListingPlatformInput = z.infer<typeof S2sListingPlatformInputSchema>;

// Its answer: the consent, and the document it verifies against, both handed on to that platform as they are.
export const S2sListingConsentSchema = z.object({
    identity: SandboxIdentityV2Schema,
    consent: S2sListingStatementSchema,
});
export type S2sListingConsent = z.infer<typeof S2sListingConsentSchema>;

export const S2S_LISTED_ON_STATES = ["off", "announcing", "listed", "hidden", "failed", "withdrawing"] as const;
export const S2sListedOnSchema = z.object({
    platform: S2sListingPlatformSchema,
    addedAt: z.number().int().nonnegative().describe("When a person here let it list this sandbox, in epoch milliseconds."),
    state: z
        .enum(S2S_LISTED_ON_STATES)
        .describe(
            "off: this sandbox is not listed, so nothing is announced there. announcing: not answered yet. listed: its directory holds the current card. hidden: it took the card and shows it to nobody. failed: the last announce was refused or did not reach it. withdrawing: removed here, its card still being dropped there.",
        ),
    at: z.number().int().nonnegative().optional().describe("When it last answered, in epoch milliseconds."),
    error: z.string().max(500).optional().describe("Why the last announce or withdrawal did not land, in words."),
});
export type S2sListedOn = z.infer<typeof S2sListedOnSchema>;

// GET /s2s/me/listing/platforms, and the answer of every change to them.
export const S2sListingPlatformsSchema = z.object({
    home: z
        .object({ platformId: z.string().max(100).optional().describe("This sandbox's row on its home platform, once an announce named it.") })
        .describe("The platform whose connect token this sandbox holds: an editor whose row has this id is that platform's, and lists it through its token."),
    platforms: z.array(S2sListedOnSchema).describe("The other platforms it is listed on, oldest first."),
});
export type S2sListingPlatforms = z.infer<typeof S2sListingPlatformsSchema>;
