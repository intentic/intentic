import { readFileSync } from "node:fs";
import { join } from "node:path";
import { schnorr } from "@noble/curves/secp256k1.js";
import { falcon1024 } from "@noble/post-quantum/falcon.js";
import { z } from "zod";
import type { BridgeItem } from "../records.js";
import { atlasHash, checkAtlas, contentCid, parseAtlas, verifyAtlas } from "./atlas.js";
import { expandLinks, parseBluesky } from "./bluesky.js";
import { checkNostr, nostrAuthor, nostrEventId, type NostrEvent, parseNostr, verifyNostr } from "./nostr.js";
import { parseFeed } from "./rss.js";

// Answers recorded from the live sources on 2026-12-01 and trimmed to a few items each (fixtures/): Lobsters, hnrss, Hacker
// News's own feed (2026-12-03), Ars Technica and Simon Willison's Atom feed as served; Bluesky from the public AppView's getAuthorFeed for bsky.app, one item
// per embed kind (a page of 100, since the first 30 held no recordWithMedia).
const fixture = (name: string): string => readFileSync(join(import.meta.dirname, `fixtures`, name), `utf8`);
const byId = (items: readonly BridgeItem[], nativeId: string): BridgeItem => {
    const item = items.find((candidate) => candidate.nativeId === nativeId);
    if (item === undefined) {
        throw new Error(`no item ${nativeId}`);
    }
    return item;
};

const RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Example</title><link>https://example.com/</link><language>pl</language>
    <item>
      <title>First &amp; foremost</title>
      <link>https://example.com/a</link>
      <guid>urn:a</guid>
      <pubDate>Fri, 27 Nov 2026 10:00:00 GMT</pubDate>
      <dc:creator>Ada</dc:creator>
      <category>energy</category>
      <content:encoded><![CDATA[<p>Hello <b>world</b></p><script>alert(1)</script>]]></content:encoded>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en">
  <title>Atom</title>
  <link rel="self" href="/atom.xml"/><link href="/"/>
  <icon>/favicon.png</icon>
  <author><name>Grace</name><uri>https://grace.example</uri></author>
  <entry>
    <id>tag:example.com,2026:1</id>
    <title>Atom entry</title>
    <link rel="alternate" href="/posts/1"/>
    <link rel="replies" type="application/atom+xml" href="/posts/1/comments.xml"/>
    <link rel="replies" type="text/html" href="/posts/1#talk-elsewhere"/>
    <link rel="replies" type="text/html" href="https://forum.example/t/1"/>
    <published>2026-11-27T09:00:00Z</published>
    <summary>Short</summary>
    <category term="science"/>
  </entry>
</feed>`;

const JSON_FEED = JSON.stringify({
    version: `https://jsonfeed.org/version/1.1`,
    title: `Lin's notes`,
    home_page_url: `https://example.com/`,
    favicon: `https://example.com/favicon.ico`,
    language: `en`,
    authors: [{ name: `Lin` }],
    items: [{ id: `j1`, url: `https://example.com/j1`, title: `JSON item`, content_html: `<p>Plain body <img src="/pic.png"></p>`, date_published: `2026-11-26T08:00:00Z`, tags: [`ai`] }],
});

describe(`feeds`, () => {
    it(`normalizes RSS 2.0 to schema.org without markup or scripts, unsigned over HTTPS from the feed's host`, () => {
        const [item] = parseFeed(RSS, `https://example.com/feed.xml`);
        expect(item?.proof).toEqual({ status: `unsigned`, scheme: `https`, via: `example.com`, checks: [] });
        expect(item?.original).toBeUndefined();
        expect(item?.record).toMatchObject({
            "@type": `Article`,
            headline: `First & foremost`,
            articleBody: `Hello world`,
            url: `https://example.com/a`,
            datePublished: `2026-11-27T10:00:00.000Z`,
            author: { "@type": `Person`, name: `Ada` },
            publisher: { "@type": `Organization`, name: `Example`, url: `https://example.com/` },
            inLanguage: `pl`,
            keywords: [`energy`],
            sdPublisher: { name: `intentic.network/rss` },
            isBasedOn: [`https://example.com/feed.xml`, `urn:a`],
        });
    });

    it(`resolves Atom's relative links, its feed-level author and icon, and its HTML replies link`, () => {
        const [item] = parseFeed(ATOM, `https://example.com/atom.xml`);
        expect(item?.nativeId).toBe(`tag:example.com,2026:1`);
        expect(item?.record.url).toBe(`https://example.com/posts/1`);
        expect(item?.record.author).toMatchObject({ name: `Grace`, url: `https://grace.example/` });
        expect(item?.record.publisher).toEqual({ "@type": `Organization`, name: `Atom`, url: `https://example.com/`, logo: `https://example.com/favicon.png` });
        // The first HTML replies link is the post's own page (a fragment of it): no discussion elsewhere is named by it.
        expect(item?.record.discussionUrl).toBeUndefined();
        expect(item?.record.keywords).toEqual([`science`]);
        expect(item?.record.inLanguage).toBe(`en`);
    });

    it(`reads JSON Feed, its publisher and the first picture of its HTML`, () => {
        const [item] = parseFeed(JSON_FEED, `https://example.com/feed.json`);
        expect(item?.record).toMatchObject({
            "@type": `BlogPosting`, headline: `JSON item`, articleBody: `Plain body`, author: { name: `Lin` }, keywords: [`ai`],
            publisher: { name: `Lin's notes`, url: `https://example.com/`, logo: `https://example.com/favicon.ico` },
            image: [`https://example.com/pic.png`],
        });
    });

    it(`takes Media RSS images first, thumbnails only without them, and an HTML picture last, never a tracking pixel`, () => {
        const items = parseFeed(`<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>M</title>
            <item><guid>a</guid><title>a</title><link>https://m.example/a</link>
                <media:content url="https://m.example/full.jpg" medium="image"><media:thumbnail url="https://m.example/small.jpg"/></media:content>
                <enclosure url="https://m.example/full.jpg" type="image/jpeg"/><enclosure url="https://m.example/talk.mp3" type="audio/mpeg"/>
                <description>&lt;img src="/inline.png"&gt;</description></item>
            <item><guid>b</guid><title>b</title><link>https://m.example/b</link>
                <media:group><media:content url="https://m.example/b.mp4" type="video/mp4"/><media:thumbnail url="https://m.example/b.jpg"/></media:group></item>
            <item><guid>c</guid><title>c</title><link>https://m.example/posts/c</link>
                <description>&lt;img src="https://t.example/pixel.gif" width="1" height="1"&gt;&lt;img src="data:image/png;base64,AA"&gt;&lt;img src="../c.webp"&gt;&lt;img src="/second.png"&gt;</description></item>
        </channel></rss>`, `https://m.example/feed`);
        expect(items.map((item) => item.record.image)).toEqual([[`https://m.example/full.jpg`], [`https://m.example/b.jpg`], [`https://m.example/c.webp`]]);
    });

    it(`refuses what is no feed`, () => {
        expect(() => parseFeed(`<html><body>nope</body></html>`, `https://example.com/`)).toThrow(`Expected RSS 2.0, Atom or JSON Feed`);
    });
});

describe(`recorded feeds`, () => {
    it(`Lobsters: the story links out, the thread is the discussion, and the "Comments" body is dropped`, () => {
        const items = parseFeed(fixture(`lobsters.xml`), `https://lobste.rs/rss`);
        expect(items).toHaveLength(3);
        expect(byId(items, `https://lobste.rs/s/5kmyma`).record).toMatchObject({
            headline: `The Big List of Slop`,
            url: `https://ohadravid.github.io/posts/2026-11-list-of-slop/`,
            discussionUrl: `https://lobste.rs/s/5kmyma/big_list_slop`,
            publisher: { name: `Lobsters`, url: `https://lobste.rs/` },
            keywords: [`practices`],
        });
        expect(items.map((item) => item.record.articleBody)).toEqual([undefined, undefined, undefined]);
        expect(items.map((item) => item.proof.via)).toEqual([`lobste.rs`, `lobste.rs`, `lobste.rs`]);
    });

    it(`hnrss: "Article URL … Points … # Comments" is no body, the Hacker News thread is the discussion`, () => {
        const items = parseFeed(fixture(`hnrss.xml`), `https://hnrss.org/frontpage`);
        const [first] = items;
        expect(first?.record).toMatchObject({
            headline: `15% of Black Friday and Cyber Monday Deals Were Fake`,
            url: `https://pricelasso.com/blog/black-friday-cyber-monday-fake-deals`,
            discussionUrl: `https://news.ycombinator.com/item?id=50721272`,
            author: { name: `bashevis` },
            publisher: { name: `Hacker News: Front Page`, url: `https://news.ycombinator.com/` },
        });
        expect(items.every((item) => item.record.articleBody === undefined)).toBe(true);
        expect(first?.proof).toEqual({ status: `unsigned`, scheme: `https`, via: `hnrss.org`, checks: [] });
    });

    it(`Hacker News's own feed: the bare "Comments" link is no body, the thread is the discussion, the article is the item`, () => {
        const items = parseFeed(fixture(`hn.xml`), `https://news.ycombinator.com/rss`);
        expect(items).toHaveLength(3);
        expect(items[0]?.nativeId).toBe(`https://www.grilled.media/feed-a-bee/`);
        expect(items[0]?.record).toMatchObject({
            headline: `Bayer's 'Feed a Bee' campaign was used to fight bee protections`,
            url: `https://www.grilled.media/feed-a-bee/`,
            datePublished: `2026-12-03T14:43:06.000Z`,
            discussionUrl: `https://news.ycombinator.com/item?id=50746447`,
            publisher: { name: `Hacker News`, url: `https://news.ycombinator.com/` },
        });
        expect(items.every((item) => item.record.articleBody === undefined)).toBe(true);
        expect(items[0]?.proof).toEqual({ status: `unsigned`, scheme: `https`, via: `news.ycombinator.com`, checks: [] });
    });

    it(`Ars Technica: the channel logo, one Media RSS picture per story (not its thumbnail), and no discussion on its own page`, () => {
        const items = parseFeed(fixture(`arstechnica.xml`), `https://feeds.arstechnica.com/arstechnica/index`);
        const [first] = items;
        expect(first?.record.publisher).toEqual({ "@type": `Organization`, name: `Ars Technica`, url: `https://arstechnica.com/`, logo: `https://cdn.arstechnica.net/wp-content/uploads/2016/10/cropped-ars-logo-512_480-60x60.png` });
        expect(first?.record.image).toEqual([`https://cdn.arstechnica.net/wp-content/uploads/2026/12/Spectrum-Super-Heavy-2-C-Isar-Aerospace-1152x648-1796158205.jpg`]);
        expect(first?.record.discussionUrl).toBeUndefined();
        expect(first?.record.articleBody).toContain(`Isar Aerospace, the Munich-based startup`);
        expect(first?.record.author?.name).toBe(`Stephen Clark`);
    });

    it(`Simon Willison's Atom: the feed as publisher, and the first picture of an entry's HTML`, () => {
        const items = parseFeed(fixture(`simonwillison.xml`), `https://simonwillison.net/atom/everything/`);
        expect(items.map((item) => item.record.publisher)).toEqual(items.map(() => ({ "@type": `Organization`, name: `Simon Willison's Weblog`, url: `http://simonwillison.net/` })));
        expect(items.map((item) => item.record.image)).toEqual([[], [`https://docs.datasette.io/en/latest/_images/many-to-many-table.webp`], [`https://static.simonwillison.net/static/2026-11-30/image_crop_1896x888_w1896_q1.0.webp`]]);
        expect(items[0]?.record.articleBody).toContain(`Astral's fast type checker for Python has hit 1.0`);
        expect(items[0]?.record.discussionUrl).toBeUndefined();
    });
});

describe(`bluesky`, () => {
    const items = parseBluesky(fixture(`bluesky.json`), `bsky.app`);
    const post = (key: string): BridgeItem => {
        const item = items.find((candidate) => candidate.nativeId.endsWith(`/${key}`));
        if (item === undefined) {
            throw new Error(`no post ${key}`);
        }
        return item;
    };

    it(`maps posts and reposts with the author's handle and face, signed but not checked yet`, () => {
        expect(items).toHaveLength(7);
        const repost = post(`3n2i3pqe73k2n`);
        expect(repost.record).toMatchObject({
            "@type": `SocialMediaPosting`,
            url: `https://bsky.app/profile/did%3Aplc%3A4qmldhjmsvozldytrmot62gt/post/3n2i3pqe73k2n`,
            author: {
                name: `Chuck Tingle`, alternateName: `chucktingle.bsky.social`, identifier: `did:plc:4qmldhjmsvozldytrmot62gt`,
                image: `https://cdn.bsky.app/img/avatar/plain/did:plc:4qmldhjmsvozldytrmot62gt/bafkreicllgpxmronwgq2qtyzafgesfwz35rv2rrp5xf7exfa7t4vrtinni`,
            },
        });
        expect(repost.record.associatedMedia).toBeUndefined();
        expect(repost.record.sharedContent).toBeUndefined();
        expect(repost.proof).toEqual({
            status: `pending`, scheme: `atproto-repo`, signer: `did:plc:4qmldhjmsvozldytrmot62gt`,
            binding: { kind: `handle`, value: `chucktingle.bsky.social`, verified: false }, via: `public.api.bsky.app`, checks: [],
        });
        expect(repost.original).toEqual({ uri: `at://did:plc:4qmldhjmsvozldytrmot62gt/app.bsky.feed.post/3n2i3pqe73k2n`, cid: `bafyreibcydwmer5ja3pzd46p6zrrv6adwc3et7uhjzuadgoleutkrsppei` });
    });

    it(`writes a link facet out in full and points a video at the post`, () => {
        const video = post(`3n2opitxdyc2j`);
        expect(video.record.text).toContain(`enable beta features here: https://bsky.app/settings/beta-features. Let us know`);
        expect(video.record.associatedMedia).toEqual([{
            "@type": `VideoObject`,
            contentUrl: `https://bsky.app/profile/did%3Aplc%3Az72i7hdynmk6r22z27h6tvur/post/3n2opitxdyc2j`,
            thumbnailUrl: `https://video.bsky.app/watch/did%3Aplc%3Az72i7hdynmk6r22z27h6tvur/bafkreiavlqznqay24hdpwzzr7tjsy65gbjggiwug2djr6nfw7lszaztrk4/thumbnail.jpg`,
            caption: expect.stringContaining(`A video demonstrating the new post views feature`),
            width: 1080,
            height: 1728,
        }]);
        expect(video.record.image).toEqual([]);
    });

    it(`keeps pictures with their alt text and shape, the full size in image too`, () => {
        const pictures = post(`3n2m24be4e223`);
        const full = `https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:z72i7hdynmk6r22z27h6tvur/bafkreiau3zyexluy3ri4q4az2fiiagzsmn5x4drfv2pttv7z4bzxd7nopu`;
        expect(pictures.record.associatedMedia).toEqual([{
            "@type": `ImageObject`, contentUrl: full,
            thumbnailUrl: `https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:z72i7hdynmk6r22z27h6tvur/bafkreiau3zyexluy3ri4q4az2fiiagzsmn5x4drfv2pttv7z4bzxd7nopu`,
            caption: `Graphic showing the Germ DM button at the top of a Bluesky profile.`, width: 2400, height: 2400,
        }]);
        expect(pictures.record.image).toEqual([full]);
    });

    it(`shares the post it quotes, a link's preview, and both pictures and a quote; a quoted feed is left out`, () => {
        expect(post(`3n3fbpqxoj227`).record.sharedContent).toEqual({
            "@type": `SocialMediaPosting`,
            text: expect.stringContaining(`Bluesky now travelling faster than shockwaves.`),
            url: `https://bsky.app/profile/did%3Aplc%3Aepihigio3d7un7u3gpqiy5gv/post/3n3fbkrxm5k2t`,
            author: expect.objectContaining({ name: `Andrew D Thaler`, alternateName: `drandrewthaler.bsky.social`, identifier: `did:plc:epihigio3d7un7u3gpqiy5gv` }),
            datePublished: `2026-11-28T17:55:23.430Z`,
        });
        expect(post(`3myaysp7gmt2o`).record.sharedContent).toEqual({
            "@type": `WebPage`,
            headline: `Get Ready to Vote`,
            text: expect.stringContaining(`We help you vote, no matter what.`),
            url: `https://turbovote.org/?r=bluesky&utm_source=bluesky&utm_medium=blog`,
            image: `https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:eon2iu7v3x2ukgxkqaf7e5np/bafkreib6uk2fwfdtlqb6bkca3kgvxjzo25rcdzsudhb4sbxiwfy56zy3ju`,
        });
        const both = post(`3mxkb3qz4cs27`);
        expect(both.record.associatedMedia).toEqual([expect.objectContaining({ "@type": `ImageObject`, width: 1080, height: 1440 })]);
        expect(both.record.sharedContent).toMatchObject({ "@type": `SocialMediaPosting`, author: { alternateName: `robdogdraws.bsky.social` }, url: `https://bsky.app/profile/did%3Aplc%3A5dha4eux2jvil7raud3rlbed/post/3mxk4ubvur22l` });
        expect(post(`3n3axw5wqu22q`).record.sharedContent).toBeUndefined();
    });

    it(`covers a post its author or a labeller marked sensitive`, () => {
        const answer = z.object({ feed: z.array(z.looseObject({ post: z.looseObject({ record: z.looseObject({}) }) })) }).parse(JSON.parse(fixture(`bluesky.json`)));
        const [first, second] = answer.feed;
        if (first === undefined || second === undefined) {
            throw new Error(`the fixture has two posts`);
        }
        first.post[`labels`] = [{ src: `did:plc:labeller`, val: `graphic-media` }];
        second.post.record[`labels`] = { $type: `com.atproto.label.defs#selfLabels`, values: [{ val: `nudity` }] };
        const labelled = parseBluesky(JSON.stringify(answer), `bsky.app`);
        expect(labelled.map((item) => item.record.contentRating)).toEqual([`sensitive`, `sensitive`, undefined, undefined, undefined, undefined, undefined]);
    });

    it(`counts facet ranges in UTF-8 bytes`, () => {
        const text = `zażółć → example.com/a… end`;
        const byteStart = Buffer.byteLength(`zażółć → `);
        const byteEnd = byteStart + Buffer.byteLength(`example.com/a…`);
        const facet = { index: { byteStart, byteEnd }, features: [{ $type: `app.bsky.richtext.facet#link`, uri: `https://example.com/a/long/path` }] };
        expect(expandLinks(text, [facet])).toBe(`zażółć → https://example.com/a/long/path end`);
        expect(expandLinks(text, [{ ...facet, features: [{ $type: `app.bsky.richtext.facet#link`, uri: `javascript:alert(1)` }] }])).toBe(text);
    });

    it(`reads a post the AppView sent without a cid`, () => {
        const feed = { feed: [{ post: { uri: `at://did:plc:abc/app.bsky.feed.post/3k`, author: { did: `did:plc:abc`, handle: `ada.bsky.social`, displayName: `Ada` }, record: { text: `Hello Bluesky`, createdAt: `2026-11-27T10:00:00Z`, langs: [`en`] } } }] };
        const [item] = parseBluesky(JSON.stringify(feed), `ada.bsky.social`);
        expect(item?.record).toMatchObject({ text: `Hello Bluesky`, url: `https://bsky.app/profile/did%3Aplc%3Aabc/post/3k`, author: { name: `Ada`, identifier: `did:plc:abc` }, inLanguage: `en` });
        expect(item?.original).toEqual({ uri: `at://did:plc:abc/app.bsky.feed.post/3k` });
    });

    // 2026-12-01, live: the AppView rewrote atproto.com's link cards from the standard.site documents they link, so the
    // card it showed was not the card the author signed, and the verifier rightly failed honest posts.
    it(`takes a link card's address and words from the signed record, and only its picture from the AppView`, () => {
        const signed = { $type: `app.bsky.embed.external`, external: { uri: `https://atproto.com/blog/moderation-in-spaces`, title: `Moderation in Spaces - AT Protocol`, description: `Moderation is critical.` } };
        const view = { $type: `app.bsky.embed.external#view`, external: { uri: `https://atproto.com/blog/moderation-in-spaces`, title: `Moderation in Spaces`, description: `A longer description the AppView found elsewhere.`, thumb: `https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:abc/bafkreib@jpeg` } };
        const feed = { feed: [{ post: { uri: `at://did:plc:abc/app.bsky.feed.post/3k`, cid: `bafy`, author: { did: `did:plc:abc`, handle: `atproto.com` }, record: { text: `New post`, createdAt: `2026-12-01T10:00:00Z`, embed: signed }, embed: view } }] };
        const [item] = parseBluesky(JSON.stringify(feed), `atproto.com`);
        expect(item?.record.sharedContent).toMatchObject({ "@type": `WebPage`, url: signed.external.uri, headline: signed.external.title, text: signed.external.description, image: view.external.thumb });
    });
});

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString(`hex`);

const signedEvent = (content: string, tags: string[][] = [[`t`, `nostr`]]): NostrEvent => {
    const secret = schnorr.utils.randomSecretKey();
    const pubkey = toHex(schnorr.getPublicKey(secret));
    const unsigned = { pubkey, created_at: 1_795_800_000, kind: 1 as const, tags, content };
    const id = nostrEventId(unsigned);
    return { ...unsigned, id, sig: toHex(schnorr.sign(Buffer.from(id, `hex`), secret)) };
};

describe(`nostr`, () => {
    it(`decodes the NIP-19 npub test vector`, () => {
        expect(nostrAuthor(`npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg`)).toBe(`7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e`);
    });

    it(`refuses an npub with a broken checksum`, () => {
        expect(() => nostrAuthor(`npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjpth`)).toThrow(`checksum`);
    });

    it(`verifies a signed event, keeps it as the original, and keeps the key apart from the claimed author`, () => {
        const event = signedEvent(`gm`);
        expect(verifyNostr(event)).toBe(true);
        const item = parseNostr(event, `wss://relay.example`);
        expect(item.proof).toEqual({
            status: `verified`, scheme: `nostr-schnorr`, signer: event.pubkey, binding: { kind: `key`, value: event.pubkey, verified: true }, via: `relay.example`,
            checks: [{ check: `content-hash`, ok: true, value: event.id }, { check: `signature`, ok: true, value: event.pubkey }],
        });
        expect(item.original).toEqual(event);
        expect(item.record).toMatchObject({ "@type": `SocialMediaPosting`, text: `gm`, keywords: [`nostr`] });
    });

    it(`says which check a tampered or forged event failed`, () => {
        const event = signedEvent(`gm`);
        const altered = parseNostr({ ...event, content: `gn` }, `wss://relay.example`);
        expect(altered.proof).toMatchObject({ status: `failed`, detail: expect.stringContaining(`altered`) });
        expect(altered.proof.checks.map((check) => [check.check, check.ok])).toEqual([[`content-hash`, false], [`signature`, true]]);
        const forged = { ...event, sig: signedEvent(`gm`).sig };
        expect(checkNostr(forged)).toEqual({ hash: true, signature: false });
        expect(parseNostr(forged, `wss://relay.example`).proof.status).toBe(`failed`);
    });

    it(`lifts picture addresses out of a note into its media, and covers a content warning`, () => {
        const item = parseNostr(signedEvent(`look https://img.example/a.jpg?w=2 and https://img.example/b.PNG\nhttps://img.example/a.jpg?w=2 see https://example.com/page`, [[`content-warning`, `spoilers`]]), `wss://relay.example`);
        expect(item.record.text).toBe(`look and\n see https://example.com/page`);
        expect(item.record.associatedMedia).toEqual([{ "@type": `ImageObject`, contentUrl: `https://img.example/a.jpg?w=2` }, { "@type": `ImageObject`, contentUrl: `https://img.example/b.PNG` }]);
        expect(item.record.contentRating).toBe(`sensitive`);
        expect(parseNostr(signedEvent(`plain`), `wss://relay.example`).record.contentRating).toBeUndefined();
    });
});

describe(`atlas`, () => {
    const keys = falcon1024.keygen();
    const publicKey = Buffer.from(keys.publicKey).toString(`base64`);
    const data = {
        "@context": `https://schema.org`, "@type": `SocialMediaPosting`, text: `Hello from Atlas.`, datePublished: `2026-04-03T12:00:00.000Z`,
        author: { "@type": `Person`, name: `Atlas author`, image: { "@type": `ImageObject`, url: `https://atlas.example/face.png` } },
        publisher: { "@type": `Organization`, name: `Atlas Daily`, url: `https://atlas.example/`, logo: `https://atlas.example/logo.png` },
    };
    const envelope = { signature: Buffer.from(falcon1024.sign(atlasHash(data, publicKey), keys.secretKey)).toString(`base64`), data, author: { PublicKey: publicKey }, relayedBy: `kept verbatim` };

    it(`names the content by a CIDv1 raw sha2-256 in base32`, () => {
        expect(contentCid(data)).toMatch(/^bafkrei[a-z2-7]{52}$/u);
    });

    it(`verifies a Falcon-1024 envelope made by the documented hash, and keeps it verbatim as the original`, () => {
        expect(verifyAtlas(envelope, publicKey)).toBe(true);
        const [item] = parseAtlas(JSON.stringify([envelope]), `https://registry.example`);
        const hash = toHex(atlasHash(data, publicKey));
        expect(item?.proof).toEqual({
            status: `verified`, scheme: `atlas-falcon1024`, signer: publicKey, binding: { kind: `key`, value: publicKey, verified: true }, via: `registry.example`,
            checks: [{ check: `content-hash`, ok: true, value: hash }, { check: `signature`, ok: true, value: publicKey }],
        });
        expect(item?.original).toEqual(envelope);
        expect(item?.record).toMatchObject({
            "@type": `SocialMediaPosting`, text: `Hello from Atlas.`, author: { name: `Atlas author`, image: `https://atlas.example/face.png` },
            publisher: { name: `Atlas Daily`, url: `https://atlas.example/`, logo: `https://atlas.example/logo.png` },
        });
    });

    it(`marks a changed envelope failed, and says which check`, () => {
        const changed = { ...envelope, data: { ...data, text: `Changed.` } };
        expect(verifyAtlas(changed, publicKey)).toBe(false);
        expect(checkAtlas(changed, publicKey)).toEqual({ hash: true, signature: false });
        const [item] = parseAtlas(JSON.stringify({ envelopes: [changed] }), `https://registry.example`);
        expect(item?.proof.status).toBe(`failed`);
        expect(item?.proof.checks.map((check) => [check.check, check.ok])).toEqual([[`content-hash`, true], [`signature`, false]]);
        const [named] = parseAtlas(JSON.stringify([{ ...envelope, contentHash: contentCid({ other: true }) }]), `https://registry.example`);
        expect(named?.proof).toMatchObject({ status: `failed`, detail: expect.stringContaining(`content hash`) });
        expect(named?.proof.checks[0]).toMatchObject({ check: `content-hash`, ok: false });
    });
});
