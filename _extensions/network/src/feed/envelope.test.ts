import type { NetworkRecord, Proof } from "../server/records.js";
import type { Item, Source } from "../wire.js";
import { linkLabel, npubOf, openingOf, paragraphsOf, present, segmentsOf } from "./envelope.js";
import { identityHash, nameOfHash } from "@intentic/sandbox-contract/ids/key-face";

const source = (kind: Source[`kind`], address: string, label: string, icon: string | null = null): Source => ({
    id: `s-${label}`,
    kind,
    address,
    label,
    schemaType: `Article`,
    enabled: true,
    createdAt: 0,
    lastPollAt: null,
    nextPollAt: 0,
    failures: 0,
    lastError: null,
    etag: null,
    lastModified: null,
    icon,
});

const UNSIGNED: Proof = { status: `unsigned`, scheme: `https`, checks: [] };

const item = (record: Partial<NetworkRecord>, proof: Proof = UNSIGNED, rest: Partial<Item> = {}): Item => ({
    id: `i`,
    sourceId: `s`,
    nativeId: `n`,
    fetchedAt: 1_000,
    publishedAt: null,
    score: null,
    summary: null,
    labels: [],
    curatedAt: null,
    proof,
    record: {
        "@context": `https://schema.org`,
        "@type": `Article`,
        headline: ``,
        sdPublisher: { "@type": `SoftwareApplication`, name: `intentic.network/rss` },
        isBasedOn: [`x`],
        keywords: [],
        image: [],
        associatedMedia: [],
        ...record,
    },
    ...rest,
});

describe(`a publication's article`, () => {
    const ars = source(`rss`, `https://feeds.arstechnica.com/arstechnica/index`, `Ars Technica`);
    const article = item({
        headline: `Forget the hyperbole.`,
        url: `https://www.arstechnica.com/security/2026/12/x/`,
        author: { "@type": `Person`, name: `Dan Goodin` },
        publisher: { "@type": `Organization`, name: `Ars Technica`, logo: `https://cdn.arstechnica.net/logo.png` },
        articleBody: `Over the weekend, much of the security world was in a tizzy. `.repeat(30),
        image: [`https://cdn.arstechnica.net/thumb.jpg`],
    });

    it(`speaks as its byline, with a face drawn for that person in that source and the channel's logo on its corner`, () => {
        const shown = present(article, ars);
        expect(shown.kind).toBe(`article`);
        expect(shown.face).toMatchObject({ name: `Dan Goodin`, secondary: `Ars Technica`, byline: true, image: undefined, badge: `https://cdn.arstechnica.net/logo.png` });
        expect(shown.face.seed).toBe(identityHash(`s-Ars Technica:Dan Goodin`));
        const other = present({ ...article, record: { ...article.record, author: { "@type": `Person`, name: `Stephen Clark` } } }, ars);
        expect(other.face.seed).not.toBe(shown.face.seed);
        expect(shown.domain).toBe(`arstechnica.com`);
        expect(shown.thumbnail).toBe(`https://cdn.arstechnica.net/thumb.jpg`);
        expect(shown.seal).toBeUndefined();
    });

    it(`opens with whole sentences, offers the body to read in place, and estimates its reading time`, () => {
        const shown = present(article, ars);
        expect(shown.dek?.endsWith(`.`)).toBe(true);
        expect(shown.dek?.length).toBeLessThanOrEqual(260);
        expect(shown.body).toEqual(expect.any(String));
        expect(shown.readingMinutes).toBeGreaterThanOrEqual(1);
    });

    it(`prefers the curator's summary as its dek, marked as the curator's`, () => {
        const shown = present({ ...article, summary: `A weak attack on one scheme.` }, ars);
        expect(shown).toMatchObject({ dek: `A weak attack on one scheme.`, dekByCurator: true });
    });

    it(`draws no dek for a link post whose body was only its comments link`, () => {
        const link = item({ headline: `The Big List of Slop`, url: `https://ohadravid.github.io/posts/x/`, discussionUrl: `https://lobste.rs/s/5kmyma`, author: { "@type": `Person`, name: `ohadravid.github.io by ohrv` } });
        const shown = present(link, source(`rss`, `https://lobste.rs/rss`, `Lobsters`));
        expect(shown).toMatchObject({ dek: undefined, body: undefined, discussion: `https://lobste.rs/s/5kmyma`, domain: `ohadravid.github.io` });
        expect(shown.face).toMatchObject({ name: `ohrv`, secondary: `Lobsters`, byline: true });
        const shared = present({ ...link, record: { ...link.record, author: { "@type": `Person`, name: `ohadravid.github.io via fanf` } } }, source(`rss`, `https://lobste.rs/rss`, `Lobsters`));
        expect(shared.face).toMatchObject({ name: `fanf`, secondary: `Lobsters` });
        expect(shared.face.seed).not.toBe(shown.face.seed);
    });

    it(`speaks as the publication itself when no byline names a person, with its logo or a face of its own`, () => {
        const plain = item({ headline: `Letters`, publisher: { "@type": `Organization`, name: `Energy Weekly` } });
        const weekly = source(`rss`, `https://energy-weekly.example/feed`, `Energy Weekly`);
        expect(present(plain, weekly).face).toMatchObject({ name: `Energy Weekly`, secondary: undefined, byline: false, image: undefined, seed: identityHash(`s-Energy Weekly`) });
        expect(present(plain, { ...weekly, icon: `https://energy-weekly.example/logo.png` }).face.image).toBe(`https://energy-weekly.example/logo.png`);
    });
});

describe(`an account's post`, () => {
    const bluesky = source(`bluesky`, `bsky.app`, `Bluesky`);
    const post = (author: NonNullable<NetworkRecord[`author`]>, proof: Proof = { status: `pending`, scheme: `atproto-repo`, signer: author.identifier, checks: [] }) =>
        item({ "@type": `SocialMediaPosting`, headline: `can't repost`, text: `can't repost this again until 2037`, author }, proof);

    it(`names the author by display name and handle, wearing the signing key's face rather than the picture it claims`, () => {
        const shown = present(post({ "@type": `Person`, name: `Bluesky`, alternateName: `bsky.app`, identifier: `did:plc:z72`, image: `https://cdn.bsky.app/a.jpg` }), bluesky);
        expect(shown.face).toMatchObject({ name: `Bluesky`, secondary: `@bsky.app`, bound: false, image: undefined, seed: identityHash(`did:plc:z72`), keyName: nameOfHash(identityHash(`did:plc:z72`)) });
        expect(shown).toMatchObject({ kind: `post`, text: `can't repost this again until 2037`, seal: `pending`, repostedBy: undefined });
    });

    it(`says which source reposted a post by someone else`, () => {
        const shown = present(post({ "@type": `Person`, name: `Femmelock`, alternateName: `hemlockmimosa.bsky.social`, identifier: `did:plc:u2a` }), bluesky);
        expect(shown.repostedBy).toBe(`Bluesky`);
    });

    it(`shows the handle the proof verified as bound`, () => {
        const verified: Proof = { status: `verified`, scheme: `atproto-repo`, signer: `did:plc:z72`, binding: { kind: `handle`, value: `bsky.app`, verified: true }, checks: [] };
        const shown = present(post({ "@type": `Person`, name: `Bluesky`, alternateName: `bsky.app`, identifier: `did:plc:z72` }, verified), bluesky);
        expect(shown.face).toMatchObject({ secondary: `@bsky.app`, bound: true });
        expect(shown.seal).toBe(`verified`);
    });

    it(`names a Nostr key by its source and the key's own name, or the NIP-05 domain once verified`, () => {
        const key = `3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`;
        const nostr = source(`nostr`, key, `fiatjaf`, `https://example.com/f.png`);
        const signed: Proof = { status: `verified`, scheme: `nostr-schnorr`, signer: key, binding: { kind: `key`, value: key, verified: true }, checks: [] };
        const note = item({ "@type": `SocialMediaPosting`, headline: `gm`, text: `gm`, author: { "@type": `Person`, name: key, identifier: key } }, signed);
        expect(present(note, nostr).face).toMatchObject({ name: `fiatjaf`, secondary: nameOfHash(identityHash(key)), bound: false, image: undefined, seed: identityHash(key) });
        const named: Proof = { ...signed, binding: { kind: `domain`, value: `fiatjaf.com`, verified: true } };
        expect(present({ ...note, proof: named }, nostr).face).toMatchObject({ secondary: `fiatjaf.com`, bound: true });
    });

    it(`marks a failed signature and keeps only https media`, () => {
        const failed: Proof = { status: `failed`, scheme: `atlas-falcon1024`, signer: `AAAA`, checks: [{ check: `signature`, ok: false }] };
        const shown = present(
            item({ "@type": `SocialMediaPosting`, headline: `x`, text: `x`, associatedMedia: [{ "@type": `ImageObject`, contentUrl: `http://plain.example/a.jpg` }, { "@type": `ImageObject`, contentUrl: `https://ok.example/b.jpg` }] }, failed),
            source(`atlas`, `https://registry.example`, `Grid watch`),
        );
        expect(shown.seal).toBe(`failed`);
        expect(shown.media.map((media) => media.contentUrl)).toEqual([`https://ok.example/b.jpg`]);
    });

    it(`gives one key one face whatever name it claims, and names it by the key when it claims none`, () => {
        const key = btoa(String.fromCharCode(...Array.from({ length: 48 }, (_, index) => index)));
        const signed: Proof = { status: `verified`, scheme: `atlas-falcon1024`, signer: key, checks: [] };
        const registry = source(`atlas`, `https://registry.example`, `Atlas registry`);
        const said = (author: NetworkRecord[`author`]) => present(item({ "@type": `SocialMediaPosting`, headline: `x`, text: `x`, author }, signed), registry).face;
        expect(said({ "@type": `Organization`, name: `Heat cooperative` }).seed).toBe(said({ "@type": `Person`, name: `Grid watch` }).seed);
        expect(said({ "@type": `Organization`, name: `Heat cooperative` })).toMatchObject({ name: `Heat cooperative`, secondary: nameOfHash(identityHash(key)) });
        expect(said(undefined)).toMatchObject({ name: nameOfHash(identityHash(key)), secondary: undefined });
    });
});

describe(`links in untrusted text`, () => {
    it(`splits plain text and http(s) addresses, leaving trailing punctuation as text`, () => {
        expect(segmentsOf(`read https://github.com/nostr-protocol/nips. ok`)).toEqual([
            { kind: `text`, text: `read ` },
            { kind: `link`, href: `https://github.com/nostr-protocol/nips`, label: `github.com/nostr-protocol/nips` },
            { kind: `text`, text: `. ok` },
        ]);
    });

    it(`never links anything but an address`, () => {
        expect(segmentsOf(`javascript:alert(1) <b>x</b>`)).toEqual([{ kind: `text`, text: `javascript:alert(1) <b>x</b>` }]);
    });

    it(`shortens a long address for display`, () => {
        expect(linkLabel(`https://www.example.com/a/very/long/path/that/keeps/going/on`)).toBe(`example.com/a/very/long/path/that/k…`);
    });

    it(`never shortens the host, shows a look-alike name as punycode, and drops direction controls`, () => {
        const host = `accounts.google.com.sign-in.verify-identity.example`;
        expect(linkLabel(`https://${host}/login`).startsWith(host)).toBe(true);
        expect(linkLabel(`https://аpple.com/`)).toBe(`xn--pple-43d.com`);
        expect(linkLabel(`https://example.com/\u202Egpj.exe`)).toBe(`example.com/gpj.exe`);
    });
});

describe(`small readings`, () => {
    it(`encodes a Nostr key as its npub`, () => {
        expect(npubOf(`3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d`)).toBe(`npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6`);
    });

    it(`cuts an opening at a sentence, or a word with an ellipsis`, () => {
        expect(openingOf(`Short.`)).toBe(`Short.`);
        expect(openingOf(`word `.repeat(80)).endsWith(`…`)).toBe(true);
    });

    it(`reads a plain body as paragraphs`, () => {
        expect(paragraphsOf(`one\n\ntwo\nthree`)).toEqual([`one`, `two`, `three`]);
    });
});
