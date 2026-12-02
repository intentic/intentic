import { z } from "zod";
import { expandLinks, postUrl } from "../bridges/bluesky.js";
import { isoDate, plain, webUrl } from "../bridges/normalize.js";
import type { Media, NetworkRecord } from "../records.js";
import { parseCidString } from "./cid.js";

/* THE CARD AGAINST WHAT THE AUTHOR SIGNED. A Bluesky card is drawn from the AppView's copy of a post; the repository
   check proves only that the post's uri and CID sit in the author's signed repository. This compares the copy with the
   signed record itself, through the same normalization the bridge applies (`expandLinks`, then `plain`), so an AppView
   that serves other words under a real post's CID does not come out verified:
   - the author's DID, the words (link facets written out) and the time;
   - each picture by the blob CID inside its AppView address, with its alt text; a video by the CID in its still's address;
   - a link card's address, title and description, and its picture by CID;
   - which post is quoted.
   What the signature does not cover is not compared: the display name and avatar (the author's profile, signed apart),
   and the quoted post's own words. */

type Json = z.core.util.JSONType;

const BlobSchema = z.looseObject({ ref: z.looseObject({ $link: z.string().max(128) }) });
const ImagesSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.images`), images: z.array(z.looseObject({ image: BlobSchema, alt: z.string().optional() })).max(10) });
const VideoSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.video`), video: BlobSchema, alt: z.string().optional() });
const ExternalSchema = z.looseObject({
    $type: z.literal(`app.bsky.embed.external`),
    external: z.looseObject({ uri: z.string(), title: z.string().optional(), description: z.string().optional(), thumb: BlobSchema.optional() }),
});
const QuoteSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.record`), record: z.looseObject({ uri: z.string() }) });
const QuoteWithMediaSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.recordWithMedia`), record: z.looseObject({ record: z.looseObject({ uri: z.string() }) }), media: z.json() });
const PostSchema = z.looseObject({ $type: z.literal(`app.bsky.feed.post`), text: z.string(), createdAt: z.string().optional(), facets: z.array(z.json()).optional(), embed: z.json().optional() });

interface SignedCard {
    readonly url: string | undefined;
    readonly headline: string | undefined;
    readonly text: string | undefined;
    readonly thumb: string | undefined;
}
// What the signed embed says the card may show.
interface SignedEmbed {
    // Each picture's blob CID, with the caption the bridge makes of its alt text.
    readonly images: ReadonlyMap<string, string | undefined>;
    readonly video?: { readonly cid: string; readonly caption: string | undefined } | undefined;
    readonly card?: SignedCard | undefined;
    // The quoted post's page, as the bridge writes it.
    readonly quote?: string | undefined;
}

// The bridge's own steps for an optional text: an empty one is none, then markup goes and it is cut to the limit.
const optionalPlain = (text: string | undefined, limit: number): string | undefined => (text === undefined || text === `` ? undefined : plain(text, limit) || undefined);

const mediaOf = (media: Json | undefined): Pick<SignedEmbed, `images` | `video`> => {
    const images = ImagesSchema.safeParse(media);
    if (images.success) {
        return { images: new Map(images.data.images.map((entry) => [entry.image.ref.$link, optionalPlain(entry.alt, 2000)])) };
    }
    const video = VideoSchema.safeParse(media);
    return { images: new Map(), video: video.success ? { cid: video.data.video.ref.$link, caption: optionalPlain(video.data.alt, 2000) } : undefined };
};

const signedEmbedOf = (embed: Json | undefined): SignedEmbed => {
    const quote = QuoteSchema.safeParse(embed);
    if (quote.success) {
        return { images: new Map(), quote: postUrl(quote.data.record.uri) };
    }
    const both = QuoteWithMediaSchema.safeParse(embed);
    if (both.success) {
        return { ...mediaOf(both.data.media), quote: postUrl(both.data.record.record.uri) };
    }
    const external = ExternalSchema.safeParse(embed);
    if (external.success) {
        const { uri, title, description, thumb } = external.data.external;
        return { images: new Map(), card: { url: webUrl(uri), headline: optionalPlain(title?.slice(0, 1000), 1000), text: optionalPlain(description?.slice(0, 10000), 10000), thumb: thumb?.ref.$link } };
    }
    return mediaOf(embed);
};

// The blob CID an AppView picture address carries (`…/plain/<did>/<cid>@jpeg`, `…/watch/<did>/<cid>/thumbnail.jpg`).
export const cidInUrl = (url: string): string | undefined => {
    let segments: string[];
    try {
        segments = new URL(url).pathname.split(`/`).map((segment) => decodeURIComponent(segment));
    } catch {
        // allow(silent-catch): an address that does not parse carries no CID, which the comparison reports
        return undefined;
    }
    for (const segment of segments) {
        const candidate = segment.replace(/@[a-z0-9]+$/u, ``);
        if (/^b[a-z2-7]{50,100}$/u.test(candidate)) {
            try {
                parseCidString(candidate);
                return candidate;
            } catch {
                // allow(silent-catch): a segment shaped like a CID that is none is skipped; the next may be the CID
                continue;
            }
        }
    }
    return undefined;
};

const mediumMatches = (medium: Media, signed: SignedEmbed): boolean => {
    if (medium[`@type`] === `VideoObject`) {
        const still = medium.thumbnailUrl === undefined ? undefined : cidInUrl(medium.thumbnailUrl);
        return signed.video !== undefined && medium.caption === signed.video.caption && (still === undefined || still === signed.video.cid);
    }
    const cid = cidInUrl(medium.contentUrl);
    const thumb = medium.thumbnailUrl === undefined ? cid : cidInUrl(medium.thumbnailUrl);
    return cid !== undefined && signed.images.has(cid) && signed.images.get(cid) === medium.caption && thumb === cid;
};

const picturesMatch = (shown: NetworkRecord, signed: SignedEmbed): boolean =>
    (shown.associatedMedia ?? []).every((medium) => mediumMatches(medium, signed)) && shown.image.every((url) => signed.images.has(cidInUrl(url) ?? ``));

// Which part of what the post shares differs, if any.
const sharedDiffers = (shared: NetworkRecord[`sharedContent`], signed: SignedEmbed): string | undefined => {
    if (shared === undefined) {
        return undefined;
    }
    if (shared[`@type`] === `SocialMediaPosting`) {
        return signed.quote !== undefined && shared.url === signed.quote ? undefined : `quoted post`;
    }
    const { card } = signed;
    if (shared[`@type`] !== `WebPage` || card === undefined) {
        return `link card`;
    }
    const picture = shared.image === undefined || (card.thumb !== undefined && cidInUrl(shared.image) === card.thumb);
    return shared.url === card.url && shared.headline === card.headline && shared.text === card.text && picture ? undefined : `link card`;
};

// The parts of the card that differ from the signed record (`signed`, in ATProto's JSON form), none when it is faithful.
export const copyDiffers = (shown: NetworkRecord, signed: Json, did: string): string[] => {
    const post = PostSchema.safeParse(signed);
    if (!post.success) {
        return [`the record is not a post`];
    }
    const embed = signedEmbedOf(post.data.embed);
    const words = expandLinks(post.data.text, post.data.facets);
    const checks: readonly (readonly [string, boolean])[] = [
        [`author`, shown.author?.identifier === did],
        [`text`, (shown.text ?? ``) === plain(words) && shown.headline === plain(words.slice(0, 160), 1000)],
        [`time`, shown.datePublished === isoDate(post.data.createdAt)],
        [`pictures`, picturesMatch(shown, embed)],
    ];
    const shared = sharedDiffers(shown.sharedContent, embed);
    return [...checks.filter(([, ok]) => !ok).map(([name]) => name), ...(shared === undefined ? [] : [shared])];
};
