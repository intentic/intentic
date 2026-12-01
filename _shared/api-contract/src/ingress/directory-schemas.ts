import {
    S2S_CARD_OFFERS,
    S2sCardKeywordSchema,
    S2sCardLanguageSchema,
    S2sDirectoryCardSchema,
} from "@intentic/sandbox-contract/schemas/s2s-directory";
import { SandboxIdentityV2Schema } from "@intentic/sandbox-contract/schemas/s2s-identity";
import { z } from "zod";

/* THE PLATFORM'S DIRECTORY (docs/architecture/messages.md, "Discovery"): where listed sandboxes announce their signed
 * directory card, and where any sandbox searches for one. The platform is a directory here, not an authority: it checks
 * a card against the identity document the announcing sandbox sent before it keeps it, it may hide one, and it never
 * writes one, so every reader checks each card again at the card's own address. The connect token says which sandbox
 * is announcing or asking; nothing in a body does. */

// The most cards one search answers.
export const DIRECTORY_SEARCH_LIMIT_MAX = 50;

// POST /directory/announce: this sandbox's current card, and its identity document to check it against (the card's
// sandbox and host must be this sandbox's own, as the platform knows it).
export const DirectoryAnnounceBodySchema = z.object({
    card: S2sDirectoryCardSchema,
    identity: SandboxIdentityV2Schema,
});
export type DirectoryAnnounceBody = z.infer<typeof DirectoryAnnounceBodySchema>;
export const DirectoryAnnouncedSchema = z.object({
    state: z.enum(["listed", "hidden"]).describe("listed: searches find it. hidden: the platform keeps it and shows it to nobody."),
    seq: z.number().int().nonnegative().describe("The card the directory holds now."),
    validUntil: z.number().int().nonnegative().describe("When the directory drops it unless a newer card arrives, in epoch milliseconds."),
});
export type DirectoryAnnounced = z.infer<typeof DirectoryAnnouncedSchema>;

// POST /directory/withdraw: drop this sandbox's card, whatever it was. Answers IngressOkSchema, listed or not.
export const DirectoryWithdrawBodySchema = z.object({});

// POST /directory/search: what the asking sandbox looks for. Every filter narrows; none at all answers the most
// recently announced cards.
export const DirectorySearchBodySchema = z.object({
    query: z.string().trim().max(200).optional(),
    keyword: S2sCardKeywordSchema.optional(),
    lang: S2sCardLanguageSchema.optional(),
    offer: z.enum(S2S_CARD_OFFERS).optional(),
    limit: z.number().int().min(1).max(DIRECTORY_SEARCH_LIMIT_MAX).default(20),
});
export type DirectorySearchBody = z.input<typeof DirectorySearchBodySchema>;
export const DirectoryEntrySchema = z.object({
    card: S2sDirectoryCardSchema,
    listedAt: z.string().describe("When the sandbox was first listed, ISO 8601."),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;
export const DirectorySearchAnswerSchema = z.object({ entries: z.array(DirectoryEntrySchema) });
export type DirectorySearchAnswer = z.infer<typeof DirectorySearchAnswerSchema>;
