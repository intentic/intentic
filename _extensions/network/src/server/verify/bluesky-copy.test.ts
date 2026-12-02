import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import type { GuardedAnswer, GuardedGet } from "../../net/public.js";
import { parseBluesky } from "../bridges/bluesky.js";
import type { NetworkRecord } from "../records.js";
import { type AtprotoDeps, verifyAtprotoPost } from "./atproto.js";
import { CborLink, type CborValue } from "./cbor.js";
import { cidOf, cidString, parseCidString, RAW } from "./cid.js";
import { cidInUrl } from "./bluesky-copy.js";
import media from "./fixtures/bsky-app-media.json" with { type: "json" };
import bsky from "./fixtures/bsky-app-post.json" with { type: "json" };
import { memoryIdentityCache } from "./identity-cache.js";
import { buildRepo, didDocument, repoCar, testKey } from "./repo.testing.js";

/* AN APPVIEW'S COPY AGAINST THE SIGNED RECORD: a post whose uri and CID are real in its author's repository still fails
   when the card the AppView served says other words, names another author, or shows another picture, link card or
   quoted post. Generated posts of each embed kind, and real ones recorded from bsky.app's PDS. */

const NOW = Date.parse(`2026-12-01T12:00:00Z`);
const DID = `did:plc:abcdefghijklmnopqrstuvwx`;
const HANDLE = `alice.example.com`;
const PDS = `https://pds.example.com`;
const KEY = testKey(`p256`, 21);
const CREATED = `2026-11-30T12:00:00.000Z`;
const QUOTED = `at://did:plc:qqqqqqqqqqqqqqqqqqqqqqqq/app.bsky.feed.post/3kquoted`;

const blobCid = (seed: string): string => cidString(cidOf(RAW, new TextEncoder().encode(seed)));
const blob = (cid: string, mimeType = `image/jpeg`): CborValue => new Map<string, CborValue>([[`$type`, `blob`], [`mimeType`, mimeType], [`ref`, new CborLink(parseCidString(cid))], [`size`, 1000]]);
const map = (entries: Record<string, CborValue>): CborValue => new Map(Object.entries(entries));
const IMAGE_A = blobCid(`image a`);
const IMAGE_B = blobCid(`image b`);
const THUMB = blobCid(`card thumb`);
const VIDEO = blobCid(`video`);
const LINK = `https://example.com/a/long/path`;
// "read example.com/a/lo… now": the link facet covers the shortened address, bytes 5 to 23.
const SHORT_TEXT = `read example.com/a/lo… now`;
const FACETS = [{ index: { byteStart: 5, byteEnd: 5 + Buffer.byteLength(`example.com/a/lo…`) }, features: [{ $type: `app.bsky.richtext.facet#link`, uri: LINK }] }];

const signedPost = (embed: CborValue): CborValue =>
    map({
        $type: `app.bsky.feed.post`,
        createdAt: CREATED,
        text: SHORT_TEXT,
        facets: FACETS.map((facet) => map({ index: map({ byteStart: facet.index.byteStart, byteEnd: facet.index.byteEnd }), features: [map({ $type: `app.bsky.richtext.facet#link`, uri: LINK })] })),
        embed,
    });
const SIGNED = {
    images: signedPost(map({ $type: `app.bsky.embed.images`, images: [map({ alt: `a cat`, image: blob(IMAGE_A) }), map({ alt: `a dog`, image: blob(IMAGE_B) })] })),
    card: signedPost(map({ $type: `app.bsky.embed.external`, external: map({ uri: `https://news.example.com/story`, title: `The story`, description: `What happened`, thumb: blob(THUMB) }) })),
    quote: signedPost(map({ $type: `app.bsky.embed.record`, record: map({ uri: QUOTED, cid: blobCid(`quoted`) }) })),
    video: signedPost(map({ $type: `app.bsky.embed.video`, alt: `a clip`, video: blob(VIDEO, `video/mp4`) })),
    quoteWithPictures: signedPost(map({ $type: `app.bsky.embed.recordWithMedia`, record: map({ $type: `app.bsky.embed.record`, record: map({ uri: QUOTED, cid: blobCid(`quoted`) }) }), media: map({ $type: `app.bsky.embed.images`, images: [map({ alt: `a cat`, image: blob(IMAGE_A) })] }) })),
};
type Kind = keyof typeof SIGNED;
const REPO = buildRepo({ did: DID, key: KEY, records: new Map(Object.entries(SIGNED).map(([kind, record]) => [`app.bsky.feed.post/${kind}`, record])) });

const picture = (kind: `thumbnail` | `fullsize`, cid: string): string => `https://cdn.bsky.app/img/feed_${kind}/plain/${DID}/${cid}@jpeg`;
const imagesView = (images: readonly (readonly [string, string])[]) => ({ $type: `app.bsky.embed.images#view`, images: images.map(([cid, alt]) => ({ thumb: picture(`thumbnail`, cid), fullsize: picture(`fullsize`, cid), alt })) });
const quoteView = (uri: string) => ({ $type: `app.bsky.embed.record#viewRecord`, uri, cid: blobCid(`quoted`), author: { did: `did:plc:qqqqqqqqqqqqqqqqqqqqqqqq`, handle: `quoted.example.com` }, value: { text: `the quoted words` } });
const CARD_EXTERNAL = { uri: `https://news.example.com/story`, title: `The story`, description: `What happened`, thumb: picture(`thumbnail`, THUMB) };
// What an honest AppView serves for each signed post.
const VIEWS = {
    images: imagesView([[IMAGE_A, `a cat`], [IMAGE_B, `a dog`]]),
    card: { $type: `app.bsky.embed.external#view`, external: CARD_EXTERNAL },
    quote: { $type: `app.bsky.embed.record#view`, record: quoteView(QUOTED) },
    video: { $type: `app.bsky.embed.video#view`, cid: VIDEO, playlist: `https://video.bsky.app/watch/${encodeURIComponent(DID)}/${VIDEO}/playlist.m3u8`, thumbnail: `https://video.bsky.app/watch/${encodeURIComponent(DID)}/${VIDEO}/thumbnail.jpg`, alt: `a clip` },
    quoteWithPictures: { $type: `app.bsky.embed.recordWithMedia#view`, media: imagesView([[IMAGE_A, `a cat`]]), record: { record: quoteView(QUOTED) } },
} satisfies Record<Kind, object>;
const KINDS = [`images`, `card`, `quote`, `video`, `quoteWithPictures`] as const satisfies readonly Kind[];

interface Served {
    readonly text?: string;
    readonly did?: string;
    readonly embed?: object;
    readonly createdAt?: string;
}
// The card the bridge makes of the AppView's copy of one signed post, with what a dishonest AppView changed.
const card = (kind: Kind, served: Served = {}): NetworkRecord => {
    const post = {
        uri: `at://${DID}/app.bsky.feed.post/${kind}`,
        cid: cidString(REPO.records.get(`app.bsky.feed.post/${kind}`) ?? new Uint8Array()),
        author: { did: served.did ?? DID, handle: HANDLE, displayName: `Alice` },
        record: { text: served.text ?? SHORT_TEXT, createdAt: served.createdAt ?? CREATED, facets: FACETS },
        embed: served.embed ?? VIEWS[kind],
    };
    const [item] = parseBluesky(JSON.stringify({ feed: [{ post }] }), HANDLE);
    if (item === undefined) {
        throw new Error(`no card`);
    }
    return item.record;
};

const answer = (status: number, contentType: string, bytes: Uint8Array): GuardedAnswer => ({ status, contentType, bytes });
const depsFor = (did: string, document: object, car: Uint8Array, txt: TxtAnswer): AtprotoDeps => {
    const get: GuardedGet = async (url) => {
        const { origin, pathname } = new URL(url);
        if (`${origin}${pathname}` === `https://plc.directory/${did}`) {
            return answer(200, `application/json`, new TextEncoder().encode(JSON.stringify(document)));
        }
        if (pathname === `/xrpc/com.atproto.sync.getRecord`) {
            return answer(200, `application/vnd.ipld.car`, car);
        }
        throw new Error(`${origin} did not answer`);
    };
    return { get, txt: async () => txt, cache: memoryIdentityCache(), now: () => NOW };
};
const DEPS = depsFor(DID, didDocument(DID, KEY, HANDLE, PDS), repoCar(REPO), { kind: `records`, records: [[`did=${DID}`]] });

const check = (kind: Kind, record: NetworkRecord) =>
    verifyAtprotoPost({ uri: `at://${DID}/app.bsky.feed.post/${kind}`, cid: cidString(REPO.records.get(`app.bsky.feed.post/${kind}`) ?? new Uint8Array()), handle: HANDLE, record }, DEPS);

describe(`the AppView's copy against the signed record`, () => {
    it(`verifies an honest copy of every kind of post, links written out`, async () => {
        for (const kind of KINDS) {
            const { proof } = await check(kind, card(kind));
            expect({ kind, status: proof.status, detail: proof.detail }).toEqual({ kind, status: `verified`, detail: undefined });
        }
        expect(card(`images`).text).toBe(`read ${LINK} now`);
    });

    it(`fails forged words, another time, and another author's DID`, async () => {
        const forged = await check(`images`, card(`images`, { text: `read nothing now` }));
        expect(forged.proof).toMatchObject({ status: `failed`, detail: `the AppView's copy differs from the author's signed record: text` });
        expect(forged.proof.checks).toContainEqual(expect.objectContaining({ check: `content-hash`, ok: false }));
        expect(forged.proof.checks).toContainEqual(expect.objectContaining({ check: `signature`, ok: true }));
        expect((await check(`images`, card(`images`, { createdAt: `2020-01-01T00:00:00.000Z` }))).proof.detail).toContain(`time`);
        expect((await check(`images`, card(`images`, { did: `did:plc:zzzzzzzzzzzzzzzzzzzzzzzz` }))).proof.detail).toContain(`author`);
    });

    it(`fails a swapped picture, a changed alt text, and a picture added to a post that has none`, async () => {
        expect((await check(`images`, card(`images`, { embed: imagesView([[IMAGE_A, `a cat`], [blobCid(`someone else's`), `a dog`]]) }))).proof.detail).toContain(`pictures`);
        expect((await check(`images`, card(`images`, { embed: imagesView([[IMAGE_A, `a cat`], [IMAGE_B, `a wolf`]]) }))).proof.detail).toContain(`pictures`);
        expect((await check(`quoteWithPictures`, card(`quoteWithPictures`, { embed: { ...VIEWS.quoteWithPictures, media: imagesView([[IMAGE_B, `a dog`]]) } }))).proof.detail).toContain(`pictures`);
        expect((await check(`card`, card(`card`, { embed: imagesView([[IMAGE_A, `a cat`]]) }))).proof.detail).toContain(`pictures`);
        const otherClip = { ...VIEWS.video, thumbnail: `https://video.bsky.app/watch/${encodeURIComponent(DID)}/${blobCid(`another clip`)}/thumbnail.jpg` };
        expect((await check(`video`, card(`video`, { embed: otherClip }))).proof.detail).toContain(`pictures`);
    });

    it(`fails a swapped link card and another quoted post`, async () => {
        for (const external of [{ uri: `https://phish.example.net/story` }, { title: `Another story` }, { description: `Something else` }, { thumb: picture(`thumbnail`, IMAGE_A) }]) {
            const { proof } = await check(`card`, card(`card`, { embed: { ...VIEWS.card, external: { ...CARD_EXTERNAL, ...external } } }));
            expect(proof).toMatchObject({ status: `failed`, detail: `the AppView's copy differs from the author's signed record: link card` });
        }
        const other = await check(`quote`, card(`quote`, { embed: { $type: `app.bsky.embed.record#view`, record: quoteView(`at://did:plc:qqqqqqqqqqqqqqqqqqqqqqqq/app.bsky.feed.post/3kother`) } }));
        expect(other.proof.detail).toContain(`quoted post`);
    });

    it(`reads the blob CID out of the AppView's picture and video addresses`, () => {
        expect(cidInUrl(picture(`fullsize`, IMAGE_A))).toBe(IMAGE_A);
        expect(cidInUrl(`https://cdn.bsky.app/img/feed_fullsize/plain/${DID}/${IMAGE_A}`)).toBe(IMAGE_A);
        expect(cidInUrl(`https://video.bsky.app/watch/${encodeURIComponent(DID)}/${VIDEO}/thumbnail.jpg`)).toBe(VIDEO);
        expect(cidInUrl(`https://example.com/cat.jpg`)).toBeUndefined();
    });
});

describe(`real Bluesky posts, recorded with their AppView copies`, () => {
    const realDeps = (car: string): AtprotoDeps => depsFor(bsky.did, bsky.didDocument, new Uint8Array(Buffer.from(car, `base64`)), { kind: `records`, records: [[bsky.handleTxt]] });
    const realCard = (post: object): NetworkRecord => {
        const [item] = parseBluesky(JSON.stringify({ feed: [{ post }] }), `bsky.app`);
        if (item === undefined) {
            throw new Error(`no card`);
        }
        return item.record;
    };

    it(`verifies the quoting post, the picture post and the video post as the AppView served them`, async () => {
        for (const post of [{ uri: bsky.uri, cid: bsky.cid, appView: bsky.appView, car: bsky.car }, ...media.posts]) {
            const { proof } = await verifyAtprotoPost({ uri: post.uri, cid: post.cid, handle: `bsky.app`, record: realCard(post.appView) }, realDeps(post.car));
            expect({ uri: post.uri, status: proof.status, detail: proof.detail }).toEqual({ uri: post.uri, status: `verified`, detail: undefined });
        }
    });

    it(`fails the real picture post once its picture is swapped`, async () => {
        const [post] = media.posts;
        const view = JSON.parse(JSON.stringify(post?.appView ?? {}).replaceAll(`bafkreiau3zyexluy3ri4q4az2fiiagzsmn5x4drfv2pttv7z4bzxd7nopu`, IMAGE_A));
        const { proof } = await verifyAtprotoPost({ uri: post?.uri ?? ``, cid: post?.cid ?? ``, handle: `bsky.app`, record: realCard(view) }, realDeps(post?.car ?? ``));
        expect(proof).toMatchObject({ status: `failed`, detail: `the AppView's copy differs from the author's signed record: pictures` });
    });
});
