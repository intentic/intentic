import { z } from "zod";
import { AtSchema, AuthorIdSchema, KeyIdSchema, type PayloadSigner, SIGN_PURPOSES, SigSchema, type SuiteVerifier, verifyPayload } from "../author-id.js";
import { type AuthorHeads, HEAD_KEYS_MAX, KeyHeadSchema } from "../heads.js";
import { keyInForce, type KeyLogState } from "../key-log.js";
import { TYPE_NAME } from "../record-key.js";
import { PowBitsSchema } from "./request.js";
import { fail, pass, type Verdict } from "../verdict.js";

/* WHAT A HOLDER SAYS IT HOLDS, AND WHAT IT REFUSES, signed by the holder (itself an author, with a key log of its own).

   A CATALOG is paged: each page is signed on its own and lists up to CATALOG_PAGE_MAX authors, each with its per-key
   heads (the highest count and the counts held, husks included, so the gaps show), and the types and languages held of
   it. A guide
   indexes registries' catalogs and answers a search with the registries' own signed pages, so a reader checks each
   claim against the registry's key log and trusts the guide for nothing; a registry that lies in its page is caught by
   a spot check and has signed the lie.

   A page may name other holders it reads from or indexes (`peers`), so a guide that knows one registry learns of more by
   gossip, with no single list every node must start from; a peer named there is only a lead, checked like any other.

   A LABEL is a holder's signed word about something it refuses or flags. A holder may refuse anything without one;
   a label only lets it say why in a way others can quote. */

export const CATALOG_PAGE_MAX = 128;
export const CATALOG_PEERS_MAX = 32;
export const ROLES = ["shelter", "registry", "guide"] as const;
export type Role = (typeof ROLES)[number];

const TypeName = z.string().regex(TYPE_NAME);
const Language = z.string().min(2).max(35);
const Cursor = z.string().min(1).max(256);
const isHttpsBase = (value: string): boolean => URL.canParse(value) && new URL(value).protocol === "https:" && value.endsWith("/");

export const CatalogEntrySchema = z
    .object({
        author: AuthorIdSchema,
        keys: z.array(KeyHeadSchema).max(HEAD_KEYS_MAX),
        types: z.array(TypeName).max(64).exactOptional().describe("The record types held of this author; absent for all."),
        languages: z.array(Language).max(16).exactOptional(),
        shelter: z.literal(true).exactOptional().describe("This holder is the author's shelter: its write target and inbox."),
    })
    .catchall(z.json());
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

export const CatalogPageSchema = z
    .object({
        v: z.literal(4),
        holder: AuthorIdSchema,
        signer: KeyIdSchema,
        url: z.string().max(2048).refine(isHttpsBase, { message: "the https address its doors are mounted at, ending in /" }),
        roles: z.array(z.enum(ROLES)).min(1).max(ROLES.length),
        at: AtSchema,
        types: z.array(TypeName).max(64).exactOptional().describe("The record types it keeps; absent for any."),
        languages: z.array(Language).max(32).exactOptional(),
        pow: z.object({ deliver: PowBitsSchema.exactOptional(), announce: PowBitsSchema.exactOptional() }).catchall(z.json()).exactOptional().describe("The proof of work its open doors ask for."),
        authors: z.array(CatalogEntrySchema).max(CATALOG_PAGE_MAX),
        peers: z
            .array(z.string().max(2048).refine(isHttpsBase, { message: "an https address ending in /" }))
            .max(CATALOG_PEERS_MAX)
            .refine((urls) => new Set(urls).size === urls.length, { message: "each peer once" })
            .exactOptional()
            .describe("Other holders it reads from or indexes, where their doors are mounted: leads for gossip, trusted for nothing."),
        page: Cursor.exactOptional().describe("This page's cursor; absent on the first."),
        next: Cursor.exactOptional().describe("The next page's cursor; absent on the last."),
    })
    .catchall(z.json());
export type CatalogPage = z.infer<typeof CatalogPageSchema>;
export const SignedCatalogPageSchema = z.object({ catalog: CatalogPageSchema, sig: SigSchema });
export type SignedCatalogPage = z.infer<typeof SignedCatalogPageSchema>;

export const buildCatalogPage = async (catalog: CatalogPage, sign: PayloadSigner): Promise<SignedCatalogPage> => ({ catalog, sig: await sign(SIGN_PURPOSES.catalog, catalog) });

// A statement a holder signed (a catalog page, a label): signed by one of its keys in force.
const signedByHolder = (state: KeyLogState, holder: string, signer: string, check: (publicKey: string) => boolean): Verdict<true> => {
    if (holder !== state.author) {
        return fail(`it is by ${holder}, not by the holder whose key log was given`);
    }
    const record = keyInForce(state, signer);
    if (record === undefined) {
        return fail("it is signed by a key not in force");
    }
    return check(record.key.hsig) ? pass(true) : fail("its signature does not verify");
};

export const checkCatalogPage = (signed: SignedCatalogPage, holder: KeyLogState, verify: SuiteVerifier): Verdict<CatalogPage> => {
    const checked = signedByHolder(holder, signed.catalog.holder, signed.catalog.signer, (publicKey) =>
        verifyPayload({ verify, suite: "hsig/1", publicKey, purpose: SIGN_PURPOSES.catalog, payload: signed.catalog, sig: signed.sig }),
    );
    return checked.ok ? pass(signed.catalog) : checked;
};

// The heads a page claims, for coverage and ranking (heads.ts).
export const catalogHeads = (page: CatalogPage): readonly AuthorHeads[] => page.authors.map((entry) => ({ author: entry.author, keys: entry.keys }));

// MODERATION. A label names what it is about by reference (an author, an envelope, a record by key) and says what the
// holder concludes, as a short lowercase word: `spam`, `illegal`, `impersonation`, `nsfw`, or one of its own.
export const LabelSchema = z
    .object({
        v: z.literal(4),
        holder: AuthorIdSchema,
        signer: KeyIdSchema,
        at: AtSchema,
        subject: z.string().min(1).max(2048).describe("An inp: reference: the author, envelope or record it is about."),
        value: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u, "a label is a short lowercase word"),
        note: z.string().min(1).max(500).exactOptional().describe("Why, for a person."),
    })
    .catchall(z.json());
export type Label = z.infer<typeof LabelSchema>;
export const SignedLabelSchema = z.object({ label: LabelSchema, sig: SigSchema });
export type SignedLabel = z.infer<typeof SignedLabelSchema>;

export const buildLabel = async (label: Label, sign: PayloadSigner): Promise<SignedLabel> => ({ label, sig: await sign(SIGN_PURPOSES.label, label) });

export const checkLabel = (signed: SignedLabel, holder: KeyLogState, verify: SuiteVerifier): Verdict<Label> => {
    const checked = signedByHolder(holder, signed.label.holder, signed.label.signer, (publicKey) =>
        verifyPayload({ verify, suite: "hsig/1", publicKey, purpose: SIGN_PURPOSES.label, payload: signed.label, sig: signed.sig }),
    );
    return checked.ok ? pass(signed.label) : checked;
};
