import { type Bundle, formatRef, type NetworkRecord, PROFILES, RefFieldSchema, refOf } from "@intentic/network-protocol";
import { z } from "zod";
import { type BridgeItem, type NetworkRecord as FeedRecord, RecordSchema as FeedRecordSchema, type ProofCheck } from "../../server/records.js";

/* A FOLLOWED AUTHOR'S v2 RECORD AS A FEED ENVELOPE (server/records.ts): the same shape every other source's items take,
   so the feed draws it with the bodies `feed/variants.ts` already has. The record is read into the feed's schema.org
   shape, never signed again: a post or a comment keeps its words, an article its headline and body, a type the protocol
   gives no profile to and that names itself shows as a work; likes, follows, profiles and catalogs are not feed items.
   The proof says what the follower checked (the author's checkpoint signature against the pinned keys, the entry inside
   the tree it signed, and the witnesses that cosigned it when any did), and the original is the entry's bundle (the
   checkpoint, the entry and its inclusion proof), which anyone re-checks with the protocol's `checkBundle`. */

const FEED_PUBLISHER = `intentic.network/2`;

// Who stands behind a range of entries, as far as the follower verified.
export interface Signer {
    // The address the log's origin names: what its entries are referenced under.
    readonly address: string;
    // The address this source follows (its host or own domain), and whether the pinned identity names it as an own domain.
    readonly followed: string;
    readonly domainVerified: boolean;
    readonly fingerprint: string;
    // The size of the checkpoint the entries were verified against.
    readonly size: number;
    // Who served the range: the author's node, or another holder.
    readonly via: string;
    // The name the author claims (its Person/self, else its identity document's).
    readonly name: string;
    // Witnesses that cosigned that checkpoint, of the reader's.
    readonly witnessed?: { readonly count: number; readonly of: number } | undefined;
    readonly at: number;
}

// One feed item per record key: an edit replaces it in place, and a del or an erasure removes it.
export const nativeIdOf = (address: string, key: string): string => formatRef({ kind: `record`, address, key });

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

// A link a post shares with its preview, or a quoted record that lives on the web; a quote of a v2 record is not drawn yet.
const sharedOf = (record: NetworkRecord): FeedRecord[`sharedContent`] => {
    const page = WebPageInSchema.safeParse(record[`sharedContent`]);
    if (page.success) {
        return { "@type": `WebPage`, url: page.data.url, headline: page.data.name?.slice(0, 1000), text: page.data.description?.slice(0, 10_000), image: page.data.image };
    }
    const ref = refOf(RefFieldSchema.safeParse(record[`sharedContent`]).data);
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
const feedRecordOf = (record: NetworkRecord, signer: Signer, entryUri: string, at: string): FeedRecord | undefined => {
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
        author: { "@type": `Person`, name: signer.name.slice(0, 500), identifier: signer.fingerprint },
        sdPublisher: { "@type": `SoftwareApplication`, name: FEED_PUBLISHER },
        isBasedOn: [entryUri],
        inLanguage: language?.slice(0, 100),
        keywords: (Strings.safeParse(record[`keywords`]).data ?? []).slice(0, 50).map((word) => word.slice(0, 100)),
        image: (Strings.safeParse(record[`image`]).data ?? []).filter(isWeb).slice(0, 10),
        associatedMedia: mediaOf(record),
        sharedContent: sharedOf(record),
        contentRating: record[`contentRating`] === `sensitive` ? `sensitive` : undefined,
    });
    return parsed.success ? parsed.data : undefined;
};

// One verified entry as a feed item, or undefined when its record is no feed item.
export const itemOf = (signer: Signer, bundle: Bundle, leaf: string): BridgeItem | undefined => {
    const { entry } = bundle;
    if (entry.op !== `put` || entry.record === undefined) {
        return undefined;
    }
    const uri = formatRef({ kind: `entry`, address: signer.address, seq: entry.seq, leaf });
    const record = feedRecordOf(entry.record, signer, uri, entry.at);
    if (record === undefined) {
        return undefined;
    }
    const checks: ProofCheck[] = [
        { check: `signature`, ok: true, value: signer.fingerprint },
        { check: `log-inclusion`, ok: true, value: String(signer.size) },
    ];
    if (signer.witnessed !== undefined && signer.witnessed.count > 0) {
        checks.push({ check: `witnesses`, ok: true, value: `${signer.witnessed.count}/${signer.witnessed.of}` });
    }
    return {
        nativeId: nativeIdOf(signer.address, entry.key),
        record,
        proof: {
            status: `verified`,
            scheme: `intentic-log`,
            signer: signer.fingerprint,
            binding: { kind: `sandbox`, value: signer.followed, verified: signer.domainVerified },
            via: signer.via,
            checks,
            checkedAt: signer.at,
        },
        original: z.json().parse(JSON.parse(JSON.stringify(bundle))),
    };
};
