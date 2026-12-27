import { parseJsonOr } from "@intentic/base/json";
import { S2sAddressSchema, S2sFingerprintSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { CopySourceSchema } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";

// THE TWO WORDS THE EDITOR CARRIES between the sandboxes, opaque to it. Both only say who is who: the request opens
// nothing, and the offer names a ticket good for the one key in the request, so whoever else sees either can do nothing
// with it. Kept small: the keys themselves are fetched from the sandbox that has them and held to the fingerprint here.

const about = {
    v: z.literal(1),
    // The key and the address it answers at.
    fingerprint: S2sFingerprintSchema,
    host: S2sAddressSchema,
    name: CopySourceSchema.shape.name,
    sandboxId: CopySourceSchema.shape.sandboxId,
};

const RequestSchema = z.object({
    ...about,
    // The organisation holding the asking sandbox, by its own word: nothing here can check it (offer-rules.ts).
    org: z.string().max(64).optional(),
});
export type CopyRequestWord = z.infer<typeof RequestSchema>;

const OfferSchema = z.object({
    ...about,
    ticket: z.string().min(1).max(200),
    // Whose request it answers.
    for: S2sFingerprintSchema,
});
export type CopyOfferWord = z.infer<typeof OfferSchema>;

const spelled = (value: CopyRequestWord | CopyOfferWord): string => Buffer.from(JSON.stringify(value)).toString("base64url");
const read = <T>(schema: z.ZodType<T>, word: string): T | undefined =>
    schema.safeParse(parseJsonOr(Buffer.from(word.trim(), "base64url").toString("utf8"), undefined)).data;

export const requestWord = (request: CopyRequestWord): string => spelled(request);
export const offerWord = (offer: CopyOfferWord): string => spelled(offer);
export const readRequestWord = (word: string): CopyRequestWord | undefined => read(RequestSchema, word);
export const readOfferWord = (word: string): CopyOfferWord | undefined => read(OfferSchema, word);
