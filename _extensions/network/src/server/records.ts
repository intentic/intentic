import { z } from "zod";

/* THE ENVELOPE: every item, whatever source it came from, is one shape. `record` is what it says, normalized to schema.org
   JSON-LD (the view draws a card by its `@type`); `proof` is what was checked about who said it and how that signer is
   tied to the name on the card; `original` is the source's own signed payload as it arrived, kept so anyone can check it
   again. Normalization changes the representation; it never creates a signature over the normalized record. */

export const WebUrlSchema = z.url().max(4096).refine((value) => {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}, "Expected an HTTP(S) URL without credentials");
export const RecordTypeSchema = z.enum(["SocialMediaPosting", "Article", "BlogPosting", "Comment", "CreativeWork"]);
// Who a record names as its author: a claim, even when the signing key verifies; `proof.binding` says what ties the two.
const AuthorSchema = z.object({
    "@type": z.enum(["Person", "Organization"]),
    name: z.string().max(500),
    url: WebUrlSchema.optional(),
    identifier: z.string().max(4096).optional(),
    // A handle, a NIP-05 address, a key's short form: what a reader recognises the author by, beside the display name.
    alternateName: z.string().max(500).optional(),
    // The author's picture, as the source serves it.
    image: WebUrlSchema.optional(),
});
// The publication a record appeared in (an RSS channel, an Atom feed), when it is not the author.
const PublisherSchema = z.object({
    "@type": z.literal("Organization"),
    name: z.string().max(500),
    url: WebUrlSchema.optional(),
    logo: WebUrlSchema.optional(),
});
// A picture or a video the record carries, with what a screen reader says for it and its shape, so the feed reserves the
// space before it loads.
export const MediaSchema = z.object({
    "@type": z.enum(["ImageObject", "VideoObject"]),
    contentUrl: WebUrlSchema,
    thumbnailUrl: WebUrlSchema.optional(),
    caption: z.string().max(2000).optional(),
    width: z.number().int().positive().max(100000).optional(),
    height: z.number().int().positive().max(100000).optional(),
});
export type Media = z.infer<typeof MediaSchema>;
// What a post shares: a link with its preview (`WebPage`) or another post it quotes (`SocialMediaPosting`).
const SharedContentSchema = z.object({
    "@type": z.enum(["WebPage", "SocialMediaPosting", "CreativeWork"]),
    headline: z.string().max(1000).optional(),
    text: z.string().max(10000).optional(),
    url: WebUrlSchema.optional(),
    image: WebUrlSchema.optional(),
    author: AuthorSchema.optional(),
    datePublished: z.iso.datetime().optional(),
});
export const RecordSchema = z.object({
    "@context": z.literal("https://schema.org"),
    "@type": RecordTypeSchema,
    headline: z.string().max(1000),
    text: z.string().max(100000).optional(),
    articleBody: z.string().max(100000).optional(),
    url: WebUrlSchema.optional(),
    datePublished: z.iso.datetime().optional(),
    author: AuthorSchema.optional(),
    publisher: PublisherSchema.optional(),
    sdPublisher: z.object({ "@type": z.literal("SoftwareApplication"), name: z.string().max(100) }),
    isBasedOn: z.array(z.string().max(4096)).min(1).max(10),
    inLanguage: z.string().max(100).optional(),
    keywords: z.array(z.string().max(100)).max(50).default([]),
    image: z.array(WebUrlSchema).max(10).default([]),
    // Where people discuss it (a Lobsters or Hacker News thread), when that is not the record's own page.
    discussionUrl: WebUrlSchema.optional(),
    // Optional, never defaulted: a record is signed as JSON in sandboxes' logs (log/entry.ts), and a default would add a key
    // to every entry signed before it existed (its signature then fails) and to every new one (which a reader from before
    // strips, and its signature fails there). `keywords` and `image` were defaulted from the first entry on.
    associatedMedia: z.array(MediaSchema).max(10).optional(),
    sharedContent: SharedContentSchema.optional(),
    // `sensitive` when the author or the source labelled it (Bluesky self-labels, a Nostr content-warning): the feed
    // covers its media until asked.
    contentRating: z.literal("sensitive").optional(),
});
export type NetworkRecord = z.infer<typeof RecordSchema>;

// HOW A SIGNATURE WAS CHECKED. `https` is no signature at all: the record is only as good as the site that served it.
// `intentic-log` is a sandbox's v1 or v2 log entry under its signed checkpoint; `intentic-envelope` an intentic-network/4
// envelope checked on its own against its author's key set (`key-set`; an item an intentic-network/3 read stored says
// `key-log`, its author's key log then).
const ProofSchemeSchema = z.enum(["nostr-schnorr", "atlas-falcon1024", "atproto-repo", "intentic-log", "intentic-envelope", "https"]);
// One step of a check, structured so the view can word it in the reader's language. `value` is what the step was about
// (a hash, a key, a revision, a domain), shown beside it.
const ProofCheckSchema = z.object({
    check: z.enum(["content-hash", "signature", "repo-inclusion", "log-inclusion", "key-log", "key-set", "witnesses", "handle", "domain"]),
    ok: z.boolean(),
    value: z.string().max(4096).optional(),
});
export type ProofCheck = z.infer<typeof ProofCheckSchema>;
export const ProofSchema = z.object({
    // verified: every check passed. failed: one did not (a forged or altered record). pending: signed, not checked yet.
    // unsigned: nothing to check.
    status: z.enum(["verified", "failed", "pending", "unsigned"]),
    scheme: ProofSchemeSchema,
    // The key or identifier that signed: a Nostr public key (hex), an Atlas Falcon key, a DID, a sandbox key fingerprint.
    signer: z.string().max(4096).optional(),
    // What ties the signer to the name on the card: the key itself (the one this source follows), a domain (NIP-05), a
    // handle (ATProto, both ways), or a sandbox's address. `verified` false means only claimed.
    binding: z.object({
        kind: z.enum(["key", "domain", "handle", "sandbox"]),
        // 4096, as `signer`: a key binding names the key itself, and a Falcon-1024 key is about 2400 characters of base64.
        value: z.string().max(4096),
        verified: z.boolean(),
        // A followed sandbox's trust level, L0-L3 (peers/peer-view.ts).
        level: z.number().int().min(0).max(3).optional(),
    }).optional(),
    // Who relayed it here: a relay, an AppView, a registry, a feed's host.
    via: z.string().max(500).optional(),
    checks: z.array(ProofCheckSchema).max(12).default([]),
    // Why it failed, or what is still to check, in plain words from the checker.
    detail: z.string().max(500).optional(),
    checkedAt: z.number().optional(),
});
export type Proof = z.infer<typeof ProofSchema>;
// The source's own payload, as it arrived (a Nostr event, an Atlas envelope, an ATProto record's repo proof, a sandbox's
// signed log entry). JSON, never reshaped: what a re-check runs on.
export const OriginalSchema = z.json();

export const BridgeItemSchema = z.object({
    nativeId: z.string().min(1).max(4096),
    nativeUrl: WebUrlSchema.optional(),
    record: RecordSchema,
    proof: ProofSchema,
    original: OriginalSchema.optional(),
});
export type BridgeItem = z.infer<typeof BridgeItemSchema>;
