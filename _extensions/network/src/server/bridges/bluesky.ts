import { z } from "zod";
import type { BridgeItem, Media, NetworkRecord } from "../records.js";
import { isoDate, recordOf, webUrl } from "./normalize.js";

/* BLUESKY, read from the public AppView without signing in: an account's posts and what it reposts, each with its pictures,
   its video, the link or the post it shares, and its link facets written out in full. The AppView's word is all this read
   has: every post is signed in its author's repository, but nothing here checked that, so its proof is `pending`, with the
   post's record CID kept as the original for the verifier (server/verify/) to fetch the repository proof against. */

const APPVIEW = `public.api.bsky.app`;
// Self-labels and moderation labels that cover a post's media until the reader asks.
const SENSITIVE = new Set([`porn`, `sexual`, `nudity`, `graphic-media`, `gore`]);

const AspectRatioSchema = z.looseObject({ width: z.number().int().positive(), height: z.number().int().positive() });
const ProfileSchema = z.looseObject({ did: z.string(), handle: z.string(), displayName: z.string().optional(), avatar: z.string().optional() });
const LabelSchema = z.looseObject({ val: z.string() });
const FacetSchema = z.looseObject({
    index: z.looseObject({ byteStart: z.number().int().min(0), byteEnd: z.number().int().min(0) }),
    features: z.array(z.looseObject({ $type: z.string(), uri: z.string().optional() })),
});
const FeedSchema = z.looseObject({
    feed: z.array(z.looseObject({
        post: z.looseObject({
            uri: z.string().startsWith(`at://`),
            cid: z.string().optional(),
            author: ProfileSchema,
            record: z.looseObject({
                text: z.string(), createdAt: z.string().optional(), langs: z.array(z.string()).optional(), tags: z.array(z.string()).optional(),
                facets: z.array(z.json()).optional(), labels: z.json().optional(), embed: z.json().optional(),
            }),
            // Read by its own `$type` below: an embed this bridge does not know is left out, never a failed read.
            embed: z.json().optional(),
            labels: z.array(z.json()).optional(),
        }),
    })),
});
type Post = z.infer<typeof FeedSchema>[`feed`][number][`post`];
type Profile = z.infer<typeof ProfileSchema>;

const ImagesViewSchema = z.looseObject({
    $type: z.literal(`app.bsky.embed.images#view`),
    images: z.array(z.looseObject({ fullsize: z.string(), thumb: z.string().optional(), alt: z.string().optional(), aspectRatio: AspectRatioSchema.optional() })),
});
const VideoViewSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.video#view`), thumbnail: z.string().optional(), alt: z.string().optional(), aspectRatio: AspectRatioSchema.optional() });
const ExternalViewSchema = z.looseObject({
    $type: z.literal(`app.bsky.embed.external#view`),
    external: z.looseObject({ uri: z.string(), title: z.string().optional(), description: z.string().optional(), thumb: z.string().optional() }),
});
const ViewRecordSchema = z.looseObject({
    $type: z.literal(`app.bsky.embed.record#viewRecord`),
    uri: z.string().startsWith(`at://`),
    author: ProfileSchema,
    value: z.looseObject({ text: z.string().optional(), createdAt: z.string().optional() }),
});
const RecordViewSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.record#view`), record: z.json() });
// Its `record` is a record view without its `$type`.
const RecordWithMediaViewSchema = z.looseObject({ $type: z.literal(`app.bsky.embed.recordWithMedia#view`), media: z.json(), record: z.looseObject({ record: z.json() }) });

type Json = z.core.util.JSONType;
type SharedContent = NonNullable<NetworkRecord[`sharedContent`]>;
interface Embedded {
    readonly media: Media[];
    readonly image: string[];
    readonly shared?: SharedContent | undefined;
}

const profileUrl = (did: string): string => `https://bsky.app/profile/${encodeURIComponent(did)}`;
// A post's own page on bsky.app, from its at:// uri (at://<did>/app.bsky.feed.post/<rkey>).
export const postUrl = (uri: string): string => {
    const [did = ``, , key = ``] = uri.slice(`at://`.length).split(`/`);
    return `${profileUrl(did)}/post/${encodeURIComponent(key)}`;
};
const authorOf = (profile: Profile) => ({
    "@type": `Person` as const,
    name: profile.displayName || profile.handle,
    alternateName: profile.handle,
    image: webUrl(profile.avatar),
    identifier: profile.did,
    url: profileUrl(profile.did),
});
const frameOf = (ratio: z.infer<typeof AspectRatioSchema> | undefined) => (ratio ? { width: ratio.width, height: ratio.height } : {});

// Pictures (each kept in `image` too, the full size) or a video. The video's playlist is HLS, which a page cannot play
// without a player, so the video points at the post on bsky.app.
const mediaOf = (embed: Json, url: string): Pick<Embedded, `media` | `image`> => {
    const images = ImagesViewSchema.safeParse(embed);
    if (images.success) {
        const media = images.data.images.flatMap((image): Media[] => {
            const contentUrl = webUrl(image.fullsize);
            return contentUrl ? [{ "@type": `ImageObject`, contentUrl, thumbnailUrl: webUrl(image.thumb), caption: image.alt || undefined, ...frameOf(image.aspectRatio) }] : [];
        });
        return { media, image: media.map((item) => item.contentUrl) };
    }
    const video = VideoViewSchema.safeParse(embed);
    if (video.success) {
        return { media: [{ "@type": `VideoObject`, contentUrl: url, thumbnailUrl: webUrl(video.data.thumbnail), caption: video.data.alt || undefined, ...frameOf(video.data.aspectRatio) }], image: [] };
    }
    return { media: [], image: [] };
};

// A link's preview card, or the post it quotes when the AppView could show it (not a blocked, deleted or feed record).
const sharedOf = (embed: Json): SharedContent | undefined => {
    const external = ExternalViewSchema.safeParse(embed);
    if (external.success) {
        const { uri, title, description, thumb } = external.data.external;
        return { "@type": `WebPage`, headline: title?.slice(0, 1000) || undefined, text: description?.slice(0, 10000) || undefined, url: webUrl(uri), image: webUrl(thumb) };
    }
    const quoted = ViewRecordSchema.safeParse(embed);
    if (quoted.success) {
        const { uri, author, value } = quoted.data;
        return { "@type": `SocialMediaPosting`, text: value.text?.slice(0, 10000) || undefined, url: postUrl(uri), author: authorOf(author), datePublished: isoDate(value.createdAt) };
    }
    return undefined;
};

const embedOf = (embed: Json | undefined, url: string): Embedded => {
    if (embed === undefined) {
        return { media: [], image: [] };
    }
    const record = RecordViewSchema.safeParse(embed);
    if (record.success) {
        return { media: [], image: [], shared: sharedOf(record.data.record) };
    }
    const both = RecordWithMediaViewSchema.safeParse(embed);
    if (both.success) {
        return { ...mediaOf(both.data.media, url), shared: sharedOf(both.data.record.record) };
    }
    return { ...mediaOf(embed, url), shared: sharedOf(embed) };
};

// The post's text with each link facet's range (UTF-8 bytes, as ATProto counts) written out as its full address: the
// text itself carries a shortened `example.com/pa...`.
export const expandLinks = (text: string, facets: readonly Json[] | undefined): string => {
    const bytes = Buffer.from(text, `utf8`);
    const links = (facets ?? [])
        .flatMap((raw) => {
            const facet = FacetSchema.safeParse(raw);
            const uri = facet.success ? facet.data.features.find((feature) => feature.$type === `app.bsky.richtext.facet#link`)?.uri : undefined;
            if (!facet.success || uri === undefined || webUrl(uri) === undefined) {
                return [];
            }
            const { byteStart, byteEnd } = facet.data.index;
            return byteStart < byteEnd && byteEnd <= bytes.length ? [{ byteStart, byteEnd, uri }] : [];
        })
        .toSorted((left, right) => left.byteStart - right.byteStart);
    const parts: Buffer[] = [];
    let at = 0;
    for (const link of links) {
        if (link.byteStart >= at) {
            parts.push(bytes.subarray(at, link.byteStart), Buffer.from(link.uri, `utf8`));
            at = link.byteEnd;
        }
    }
    parts.push(bytes.subarray(at));
    return Buffer.concat(parts).toString(`utf8`);
};

const SelfLabelsSchema = z.looseObject({ values: z.array(LabelSchema) });
// Whether the author labelled the post (self-labels) or a labeller did, with a label that covers media.
const isSensitive = (post: Post): boolean => {
    const self = SelfLabelsSchema.safeParse(post.record.labels);
    const values = [...(post.labels ?? []).flatMap((label) => { const parsed = LabelSchema.safeParse(label); return parsed.success ? [parsed.data.val] : []; }), ...(self.success ? self.data.values.map((label) => label.val) : [])];
    return values.some((value) => SENSITIVE.has(value));
};

// A link card's words as its author signed them. The AppView may rewrite a card's title and description from the page it
// links (a standard.site document's own record, 2026-12-01: "Moderation in Spaces - AT Protocol" shown as "Moderation in
// Spaces"), so the card's address and words come from the post's record, which the verifier holds the card to; only the
// picture's address, which the record names by its blob, comes from the AppView's view.
const SignedExternalSchema = z.looseObject({ external: z.looseObject({ uri: z.string(), title: z.string().optional(), description: z.string().optional() }) });
const SignedMediaSchema = z.looseObject({ media: SignedExternalSchema });
const signedCardOf = (embed: Json | undefined): z.infer<typeof SignedExternalSchema>[`external`] | undefined => {
    const direct = SignedExternalSchema.safeParse(embed);
    if (direct.success) {
        return direct.data.external;
    }
    const nested = SignedMediaSchema.safeParse(embed);
    return nested.success ? nested.data.media.external : undefined;
};
const withSignedCard = (shared: SharedContent | undefined, embed: Json | undefined): SharedContent | undefined => {
    const card = signedCardOf(embed);
    if (shared?.[`@type`] !== `WebPage` || card === undefined) {
        return shared;
    }
    return { ...shared, url: webUrl(card.uri), headline: card.title?.slice(0, 1000) || undefined, text: card.description?.slice(0, 10000) || undefined };
};

const itemOf = (post: Post, actor: string): BridgeItem => {
    const url = postUrl(post.uri);
    const text = expandLinks(post.record.text, post.record.facets);
    const view = embedOf(post.embed, url);
    const embedded = { ...view, shared: withSignedCard(view.shared, post.record.embed) };
    return {
        nativeId: post.uri,
        nativeUrl: url,
        record: recordOf(`bluesky`, {
            "@type": `SocialMediaPosting`, headline: text.slice(0, 160), text, url,
            datePublished: isoDate(post.record.createdAt),
            author: authorOf(post.author),
            isBasedOn: [`https://${APPVIEW}/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}`, post.uri],
            inLanguage: post.record.langs?.[0], keywords: post.record.tags,
            image: embedded.image, associatedMedia: embedded.media, sharedContent: embedded.shared,
            contentRating: isSensitive(post) ? `sensitive` : undefined,
        }),
        proof: { status: `pending`, scheme: `atproto-repo`, signer: post.author.did, binding: { kind: `handle`, value: post.author.handle, verified: false }, via: APPVIEW, checks: [] },
        original: post.cid === undefined ? { uri: post.uri } : { uri: post.uri, cid: post.cid },
    };
};

// The AppView's answer, read from its JSON text here at the boundary.
export const parseBluesky = (body: string, actor: string): BridgeItem[] => FeedSchema.parse(JSON.parse(body)).feed.slice(0, 100).map(({ post }) => itemOf(post, actor));
