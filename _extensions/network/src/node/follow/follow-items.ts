import { type Envelope, formatReference, type NetworkRecord, PROFILES, RefFieldSchema, referenceOf } from "@intentic/network-protocol";
import { z } from "zod";
import { type BridgeItem, type NetworkRecord as FeedRecord, RecordSchema as FeedRecordSchema, type ProofCheck } from "../../server/records.js";

/* A FOLLOWED AUTHOR'S RECORD AS A FEED ENVELOPE (server/records.ts): the same shape every other source's items take,
   so the feed draws it with the bodies `feed/variants.ts` already has. The record is read into the feed's schema.org
   shape, never signed again: a post or a comment keeps its words, an article its headline and body, a type the protocol
   gives no profile to and that names itself shows as a work; likes, follows, profiles and catalogs are not feed items.
   The proof says what the follower checked (the envelope's signature by a device key the author's key set holds in
   force at its count), and the original is the envelope itself, which anyone re-checks with the protocol's
   `checkEnvelope` against that key set. */

const FEED_PUBLISHER = `intentic.network/4`;

// Who stands behind an author's records, as far as the follower verified.
export interface Signer {
    readonly author: string;
    // The address the source follows: the author id, or the locator it was found at.
    readonly followed: string;
    // The name the author claims (its Person/self, else the identity document its locator served, else its id).
    readonly name: string;
    // How many statements its key set rests on, as checked.
    readonly statements: number;
    readonly at: number;
}

// One envelope as held: its id and who served it.
export interface HeldItem {
    readonly id: string;
    readonly envelope: Envelope;
    readonly via: string;
}

// One feed item per reference a record stands at (node-store.ts refOf): its key's, so a new version replaces the item in
// place and a DeleteAction removes it, or a one-off's envelope reference.

const Text = z.string().trim().min(1);
const Iso = z.iso.datetime();
const Strings = z.array(z.string());
const isWeb = (value: string): boolean => URL.canParse(value) && [`https:`, `http:`].includes(new URL(value).protocol);
const Web = z.string().max(4096).refine(isWeb);
const MediaInSchema = z.looseObject({
    "@type": z.enum([`ImageObject`, `VideoObject`]),
    contentUrl: Web,
    thumbnailUrl: Web.optional().catch(undefined),
    caption: z.string().max(2000).optional().catch(undefined),
    width: z.number().int().positive().max(100_000).optional().catch(undefined),
    height: z.number().int().positive().max(100_000).optional().catch(undefined),
});
// A media object the feed cannot draw (an `ni:` blob, an audio file) is left out, the others kept.
const MediaListSchema = z.array(MediaInSchema.nullable().catch(null)).catch([]);
const WebPageInSchema =z.looseObject({ "@type": z.literal(`WebPage`), url: Web, name: z.string().optional(), description: z.string().optional(), image: Web.optional().catch(undefined) });

const textOf = (record: NetworkRecord, field: string): string | undefined => Text.safeParse(record[field]).data;
const headlineOf = (text: string): string => {
    const line = text.split(`\n`, 1)[0]?.trim() ?? text;
    return line.length <= 160 ? line : `${line.slice(0, 159)}…`;
};

const mediaOf = (record: NetworkRecord): FeedRecord[`associatedMedia`] => {
    const media = MediaListSchema.parse(record[`associatedMedia`] ?? []).flatMap((each) => {
        if (each === null) {
            return [];
        }
        const { "@type": type, contentUrl, thumbnailUrl, caption, width, height } = each;
        return [{ "@type": type, contentUrl, thumbnailUrl, caption, width, height }];
    });
    return media.length === 0 ? undefined : media.slice(0, 10);
};

// A link a post shares with its preview, or a quoted record that lives on the web; a quote of a network record is not drawn yet.
const sharedOf = (record: NetworkRecord): FeedRecord[`sharedContent`] => {
    const page = WebPageInSchema.safeParse(record[`sharedContent`]);
    if (page.success) {
        return { "@type": `WebPage`, url: page.data.url, headline: page.data.name?.slice(0, 1000), text: page.data.description?.slice(0, 10_000), image: page.data.image };
    }
    const ref = referenceOf(RefFieldSchema.safeParse(record[`sharedContent`]).data);
    return ref?.kind === `web` && isWeb(ref.url) ? { "@type": `WebPage`, url: ref.url } : undefined;
};

// The words and parts each kind of record shows, or undefined for a record that is no feed item.
const bodyOf = (record: NetworkRecord): { readonly type: FeedRecord[`@type`]; readonly headline: string; readonly text?: string | undefined; readonly articleBody?: string | undefined } | undefined => {
    const type = record[`@type`];
    if (type === `SocialMediaPosting` || type === `Comment`) {
        const text = textOf(record, `text`);
        return text === undefined ? undefined : { type, headline: headlineOf(text), text };
    }
    if (type === `Article` || type === `BlogPosting`) {
        const headline = textOf(record, `headline`);
        return headline === undefined ? undefined : { type, headline, articleBody: textOf(record, `articleBody`) ?? textOf(record, `abstract`) };
    }
    if (Object.hasOwn(PROFILES, type)) {
        return undefined;
    }
    const headline = textOf(record, `headline`) ?? textOf(record, `name`);
    return headline === undefined ? undefined : { type: `CreativeWork`, headline, text: textOf(record, `text`) ?? textOf(record, `description`) };
};

// The record in the feed's shape, or undefined when it is none the feed shows (or does not fit the feed's bounds).
const feedRecordOf = (record: NetworkRecord, signer: Signer, envelopeUri: string, at: string): FeedRecord | undefined => {
    const body = bodyOf(record);
    if (body === undefined) {
        return undefined;
    }
    const url = textOf(record, `url`);
    const language = textOf(record, `inLanguage`);
    const parsed = FeedRecordSchema.safeParse({
        "@context": `https://schema.org`,
        "@type": body.type,
        headline: body.headline.slice(0, 1000),
        text: body.text,
        articleBody: body.articleBody,
        url: url !== undefined && isWeb(url) ? url : undefined,
        datePublished: Iso.safeParse(record[`datePublished`]).data ?? at,
        author: { "@type": `Person`, name: signer.name.slice(0, 500), identifier: signer.author },
        sdPublisher: { "@type": `SoftwareApplication`, name: FEED_PUBLISHER },
        isBasedOn: [envelopeUri],
        inLanguage: language?.slice(0, 100),
        keywords: (Strings.safeParse(record[`keywords`]).data ?? []).slice(0, 50).map((word) => word.slice(0, 100)),
        image: (Strings.safeParse(record[`image`]).data ?? []).filter(isWeb).slice(0, 10),
        associatedMedia: mediaOf(record),
        sharedContent: sharedOf(record),
        contentRating: record[`contentRating`] === `sensitive` ? `sensitive` : undefined,
    });
    return parsed.success ? parsed.data : undefined;
};

// One verified envelope as the feed item at `nativeId` (the reference it stands at), or undefined when its record is no
// feed item.
export const itemOf = (signer: Signer, held: HeldItem, nativeId: string): BridgeItem | undefined => {
    const { head, record } = held.envelope;
    if (record === undefined) {
        return undefined;
    }
    const feed = feedRecordOf(record, signer, formatReference({ kind: `envelope`, author: head.author, id: held.id }), head.at);
    if (feed === undefined) {
        return undefined;
    }
    const checks: ProofCheck[] = [
        { check: `signature`, ok: true, value: head.signer },
        { check: `key-set`, ok: true, value: String(signer.statements) },
    ];
    return {
        nativeId,
        record: feed,
        proof: {
            status: `verified`,
            scheme: `intentic-envelope`,
            signer: head.signer,
            // The author is the hash of its inception: the key set ties the device key that signed to it.
            binding: { kind: `key`, value: head.author, verified: true },
            via: held.via.slice(0, 500),
            checks,
            checkedAt: signer.at,
        },
        original: z.json().parse(JSON.parse(JSON.stringify(held.envelope))),
    };
};
