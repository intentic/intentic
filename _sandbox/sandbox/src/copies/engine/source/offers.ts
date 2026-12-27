import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { S2sBase64UrlSchema, S2sFingerprintSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { CopyItemSchema, CopySourceSchema } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import { defineDocument } from "../../../store/evolution/documents.js";
import type { JsonFile } from "../../../store/json-file.js";
import { openDocument } from "../../../store/open-document.js";

// WHO MAY COPY FROM HERE. An offer is a ticket for one sandbox, by the fingerprint of its key: for an hour it may look at
// what there is, and a copy it starts may read the items it named, no others, until it ends. The ticket's id is no secret,
// since it opens nothing for anyone without that key.

// Long enough to look through a plan and pick, short enough that an offer nobody used is gone by itself.
export const OFFER_MS = 60 * 60 * 1000;
// What a started copy keeps after its offer ended. A week outlasts a laptop closed over a long weekend or a slow line, and
// the target gives it back the moment its copy ends; past it, whoever still wants the rest offers again.
const GRANT_MS = 7 * 24 * 60 * 60 * 1000;

const moment = z.number().int().nonnegative();

const GrantSchema = z.object({
    // The target's own id of its copy.
    job: z.string(),
    until: moment,
    // Whether the credentials of these items go: the offer's answer and the asker's.
    credentials: z.boolean(),
    items: z.array(z.object({ id: CopyItemSchema.shape.id, credentials: z.boolean() })),
});
export type CopyGrantRow = z.infer<typeof GrantSchema>;

const OfferSchema = z.object({
    id: z.string(),
    // The one key it is for.
    fingerprint: S2sFingerprintSchema,
    to: CopySourceSchema,
    credentials: z.boolean(),
    // What fingerprints are keyed with, on both sides, for as long as it stands.
    salt: S2sBase64UrlSchema,
    by: z.string().optional(),
    offeredAt: moment,
    expiresAt: moment,
    grants: z.array(GrantSchema),
});
export type OfferRow = z.infer<typeof OfferSchema>;

export const copyOffersDocument = defineDocument({
    root: "history",
    path: "copies/offers.json",
    // Yeses given to other sandboxes by name: given again by the owner of a copy of this one.
    portability: "identity",
    schema: z.object({ offers: z.array(OfferSchema) }),
});

export interface CopyOffers {
    readonly live: () => Promise<readonly OfferRow[]>;
    readonly find: (id: string) => Promise<OfferRow | undefined>;
    readonly add: (offer: Pick<OfferRow, "fingerprint" | "to" | "credentials" | "by">) => Promise<OfferRow>;
    readonly grant: (offer: string, grant: Omit<CopyGrantRow, "until">) => Promise<void>;
    // A copy ended: its grant goes, and an offer past its time with it.
    readonly end: (offer: string, job: string) => Promise<void>;
    readonly remove: (offer: string) => Promise<boolean>;
}

const standing = (offer: OfferRow, now: number): OfferRow | undefined => {
    const grants = offer.grants.filter((grant) => grant.until > now);
    if (offer.expiresAt <= now && grants.length === 0) {
        return undefined;
    }
    return grants.length === offer.grants.length ? offer : { ...offer, grants };
};

export const openCopyOffers = (historyRoot: string, now: () => number): CopyOffers => {
    const file: JsonFile<{ offers: OfferRow[] }> = openDocument(copyOffersDocument, join(historyRoot, copyOffersDocument.path), {
        fallback: () => ({ offers: [] }),
        mode: 0o600,
    });
    const live = async (): Promise<readonly OfferRow[]> => (await file.read()).offers.flatMap((offer) => standing(offer, now()) ?? []);
    const change = async (edit: (offers: readonly OfferRow[]) => readonly OfferRow[]): Promise<void> => {
        await file.update(({ offers }) => ({ offers: edit(offers).flatMap((offer) => standing(offer, now()) ?? []) }));
    };
    return {
        live,
        find: async (id) => (await live()).find((offer) => offer.id === id),
        add: async (offer) => {
            const row: OfferRow = {
                ...offer,
                id: randomBytes(16).toString("hex"),
                salt: randomBytes(32).toString("base64url"),
                offeredAt: now(),
                expiresAt: now() + OFFER_MS,
                grants: [],
            };
            // The same sandbox offered to again: the newer press says what goes, and a copy under way keeps its own grant.
            await change((offers) => [
                ...offers.map((held) => (held.fingerprint === row.fingerprint && held.expiresAt > now() ? { ...held, expiresAt: now() } : held)),
                row,
            ]);
            return row;
        },
        grant: async (id, grant) =>
            change((offers) =>
                offers.map((offer) =>
                    offer.id === id
                        ? { ...offer, grants: [...offer.grants.filter((held) => held.job !== grant.job), { ...grant, until: now() + GRANT_MS }] }
                        : offer,
                ),
            ),
        end: async (id, job) =>
            change((offers) =>
                offers.map((offer) => (offer.id === id ? { ...offer, grants: offer.grants.filter((held) => held.job !== job) } : offer)),
            ),
        remove: async (id) => {
            const known = (await live()).some((offer) => offer.id === id);
            await change((offers) => offers.filter((offer) => offer.id !== id));
            return known;
        },
    };
};
