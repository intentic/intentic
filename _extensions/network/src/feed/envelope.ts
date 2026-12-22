import type { Media, NetworkRecord, Proof } from "../server/records.js";
import type { Item, Source } from "../wire.js";
import { identityHash, nameOfHash } from "@intentic/sandbox-contract/ids/key-face";

/* HOW AN ENVELOPE READS ON A CARD: who speaks (face, name, the line under it), what can be proven about it (the seal),
   what shape it is (a post, an article, anything else), and the parts each shape draws. Pure, so every rule here is a
   test rather than a template branch. Network text is untrusted: nothing here builds markup, and only http(s)
   addresses become links. */

export type CardKind = `post` | `article` | `work`;
export type Seal = `verified` | `failed` | `pending` | undefined;

export interface Face {
    readonly name: string;
    // The line under the name: a handle, a verified domain, the key's own name, the publication a byline wrote for.
    readonly secondary: string | undefined;
    // Whether `secondary` is what the proof's binding verified (a handle, a domain), drawn as part of the seal's claim.
    readonly bound: boolean;
    // Whether the name is a person's byline in a publication rather than the publication itself.
    readonly byline: boolean;
    // A picture the source gave for itself (a publication's logo), drawn instead of the derived face. Never a signer's
    // claimed profile picture: the signature does not cover it, and the key's face is what a forger cannot copy.
    readonly image: string | undefined;
    // The hash the derived face is drawn from (sandbox-contract ids/key-face): the signing key's, else the byline's within its source,
    // else the source's. One key, one face, whatever name it claims.
    readonly seed: string;
    // The three-word name the signing key wears in Atlas too, when a key signed it.
    readonly keyName: string | undefined;
    // The publication's logo, drawn small on a byline's face.
    readonly badge: string | undefined;
}

export interface Presented {
    readonly kind: CardKind;
    readonly face: Face;
    // "↻ Bluesky reposted": the source that brought someone else's post.
    readonly repostedBy: string | undefined;
    readonly seal: Seal;
    readonly when: number;
    // Where the original lives, or nothing (a Nostr note has no page of its own).
    readonly href: string | undefined;
    readonly discussion: string | undefined;
    readonly domain: string | undefined;
    readonly headline: string;
    // A post's words, or an article's opening.
    readonly text: string;
    // An article's dek is the curator's summary when there is one, marked as such.
    readonly dek: string | undefined;
    readonly dekByCurator: boolean;
    // The whole article, when the feed carried it, for reading in place.
    readonly body: string | undefined;
    readonly readingMinutes: number | undefined;
    readonly media: readonly Media[];
    readonly thumbnail: string | undefined;
    readonly shared: NetworkRecord[`sharedContent`];
    readonly sensitive: boolean;
    readonly labels: readonly string[];
}

const HEX_KEY = /^[0-9a-f]{64}$/u;

// A picture is drawn only from an https address (http would be mixed content) or an inline image, which fetches nothing;
// a record from the backend never carries the latter (records.ts takes only http(s)), the demo's fixtures do.
const INLINE_PICTURE = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml)[;,]/u;
export const pictureOf = (value: string | undefined): string | undefined => {
    if (value === undefined) {
        return undefined;
    }
    if (INLINE_PICTURE.test(value)) {
        return value;
    }
    try {
        return new URL(value).protocol === `https:` ? value : undefined;
    } catch {
        // allow(silent-catch): a value that is not an address draws nothing
        return undefined;
    }
};

const webOnly = (value: string | undefined): string | undefined => {
    if (value === undefined) {
        return undefined;
    }
    try {
        return [`https:`, `http:`].includes(new URL(value).protocol) ? value : undefined;
    } catch {
        // allow(silent-catch): a value that is not an address is no link
        return undefined;
    }
};

export const domainOf = (value: string | undefined): string | undefined => {
    if (value === undefined) {
        return undefined;
    }
    try {
        return new URL(value).hostname.replace(/^www\./u, ``);
    } catch {
        // allow(silent-catch): no address, no domain
        return undefined;
    }
};

// NIP-19's npub: bech32 of the 32-byte key, the form people recognise a Nostr key by.
const BECH32 = `qpzry9x8gf2tvdw0s3jn54khce6mua7l`;
const polymod = (values: readonly number[]): number => {
    const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    let check = 1;
    for (const value of values) {
        const top = check >>> 25;
        check = ((check & 0x1ffffff) << 5) ^ value;
        generators.forEach((generator, index) => {
            if ((top >>> index) & 1) {
                check ^= generator;
            }
        });
    }
    return check;
};
export const npubOf = (hex: string): string | undefined => {
    if (!HEX_KEY.test(hex)) {
        return undefined;
    }
    const words: number[] = [];
    let accumulator = 0;
    let bits = 0;
    for (let index = 0; index < hex.length; index += 2) {
        accumulator = (accumulator << 8) | Number.parseInt(hex.slice(index, index + 2), 16);
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            words.push((accumulator >>> bits) & 31);
        }
    }
    if (bits > 0) {
        words.push((accumulator << (5 - bits)) & 31);
    }
    const prefix = [...`npub`].map((char) => char.charCodeAt(0));
    const expanded = [...prefix.map((code) => code >> 5), 0, ...prefix.map((code) => code & 31)];
    const mod = polymod([...expanded, ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
    const checksum = Array.from({ length: 6 }, (_, index) => (mod >>> (5 * (5 - index))) & 31);
    return `npub1${[...words, ...checksum].map((word) => BECH32[word]).join(``)}`;
};

const words = (value: string): number => value.split(/\s+/u).filter(Boolean).length;

// The verified handle, domain or sandbox address the proof ties the signer to, when there is one. A key "bound" to
// itself says nothing a reader can recognise.
const boundValueOf = (proof: Proof): string | undefined => {
    const binding = proof.binding;
    if (binding?.verified !== true || binding.kind === `key`) {
        return undefined;
    }
    return binding.kind === `handle` ? `@${binding.value}` : binding.value;
};

// A display name worth showing: a Nostr author is "named" by a bare key, which says less than the source's own name.
const nameOf = (record: NetworkRecord): string | undefined => {
    const name = record.author?.name;
    return name === undefined || name === `` || HEX_KEY.test(name) ? undefined : name;
};

// An aggregator's byline names the linked site before the person: Lobsters says "cells.example by mkowal" for an author
// who submitted their own work and "ioccc.org via fanf" for anyone else's. The site is already on the card's foot, so
// the byline keeps the person alone.
const bylineOf = (record: NetworkRecord): string | undefined => {
    const author = nameOf(record);
    const domain = domainOf(record.url);
    if (author === undefined || domain === undefined) {
        return author;
    }
    const lower = author.toLowerCase();
    const joint = [` via `, ` by `].find((word) => lower.startsWith(`${domain}${word}`));
    return joint === undefined ? author : author.slice(domain.length + joint.length);
};

// A publication speaks through its byline when it has one: the person's face, wearing the publication's logo; else it
// speaks for itself, with its logo, or a face of its own when it has none.
const publicationFace = (item: Item, source: Source | undefined, label: string): Face => {
    const publication = item.record.publisher?.name || label;
    const person = bylineOf(item.record);
    const logo = pictureOf(item.record.publisher?.logo ?? source?.icon ?? undefined);
    const scope = source?.id ?? publication;
    if (person === undefined || person === publication) {
        return { name: publication, secondary: undefined, bound: false, byline: false, image: logo, seed: identityHash(scope), keyName: undefined, badge: undefined };
    }
    return { name: person, secondary: publication, bound: false, byline: true, image: undefined, seed: identityHash(`${scope}:${person}`), keyName: undefined, badge: logo };
};

// A signed record speaks as its key: the key's face and name, under whatever name the record claims; the line under it
// says what the proof verified, else the handle it claims, else the key's own name.
const keyFace = (item: Item, source: Source | undefined, label: string, signer: string): Face => {
    const { record, proof } = item;
    const seed = identityHash(signer);
    const keyName = nameOfHash(seed);
    // A source that follows one account (a Nostr key, a sandbox) may name it; a registry's name says nothing of the key.
    const name = nameOf(record) ?? (source === undefined || source.kind === `atlas` ? keyName : label);
    const bound = boundValueOf(proof);
    const handle = record.author?.alternateName;
    const claimed = handle === undefined ? undefined : source?.kind === `bluesky` ? `@${handle}` : handle;
    return {
        name,
        secondary: bound ?? claimed ?? (name === keyName ? undefined : keyName),
        bound: bound !== undefined,
        byline: false,
        image: undefined,
        seed,
        keyName,
        badge: undefined,
    };
};

// An unsigned account (none of the bridges reads one today) speaks for itself.
const accountFace = (item: Item, source: Source | undefined, label: string): Face => {
    const { record } = item;
    const handle = record.author?.alternateName;
    return {
        name: nameOf(record) ?? label,
        secondary: handle === undefined ? undefined : source?.kind === `bluesky` ? `@${handle}` : handle,
        bound: false,
        byline: false,
        image: pictureOf(record.author?.image ?? source?.icon ?? undefined),
        seed: identityHash(record.author?.identifier ?? source?.id ?? label),
        keyName: undefined,
        badge: undefined,
    };
};

const faceOf = (item: Item, source: Source | undefined): Face => {
    const label = source?.label ?? item.record.sdPublisher.name.replace(`intentic.network/`, ``);
    const signer = item.proof.status === `unsigned` ? undefined : item.proof.signer;
    if (signer !== undefined && signer !== ``) {
        return keyFace(item, source, label, signer);
    }
    const publication = source === undefined ? item.record.publisher !== undefined : source.kind === `rss`;
    return publication ? publicationFace(item, source, label) : accountFace(item, source, label);
};

// A Bluesky author feed carries the account's reposts: a post by someone the source does not name was reposted by it.
const reposter = (item: Item, source: Source | undefined): string | undefined => {
    if (source?.kind !== `bluesky`) {
        return undefined;
    }
    const author = item.record.author;
    const address = source.address.replace(/^@/u, ``).toLowerCase();
    const own = [author?.alternateName, author?.identifier].some((value) => value?.toLowerCase() === address);
    return author === undefined || own ? undefined : source.label;
};

const sealOf = (proof: Proof): Seal => (proof.status === `unsigned` ? undefined : proof.status);

const kindOf = (record: NetworkRecord): CardKind => {
    const type = record[`@type`];
    if (type === `SocialMediaPosting` || type === `Comment`) {
        return `post`;
    }
    return type === `Article` || type === `BlogPosting` ? `article` : `work`;
};

const mediaOf = (record: NetworkRecord): Media[] => {
    const carried = (record.associatedMedia ?? []).filter((media) => pictureOf(media.contentUrl) !== undefined || pictureOf(media.thumbnailUrl) !== undefined);
    if (carried.length > 0) {
        return carried.slice(0, 4);
    }
    return (record.image ?? [])
        .filter((url) => pictureOf(url) !== undefined)
        .slice(0, 4)
        .map((url) => ({ "@type": `ImageObject` as const, contentUrl: url }));
};

// The opening of an article for its dek: whole sentences up to about two lines, never a cut mid-word.
export const openingOf = (text: string, limit = 260): string => {
    const flat = text.replaceAll(/\s+/gu, ` `).trim();
    if (flat.length <= limit) {
        return flat;
    }
    const cut = flat.slice(0, limit);
    const sentence = cut.lastIndexOf(`. `);
    if (sentence > limit * 0.5) {
        return cut.slice(0, sentence + 1);
    }
    return `${cut.slice(0, cut.lastIndexOf(` `))}…`;
};

const READING_WPM = 230;
const READ_HERE_CHARS = 700;

export const present = (item: Item, source: Source | undefined): Presented => {
    const { record } = item;
    const kind = kindOf(record);
    const href = webOnly(record.url ?? item.nativeUrl);
    const media = mediaOf(record);
    const body = record.articleBody ?? record.text ?? ``;
    const postText = record.text ?? record.articleBody ?? record.headline;
    const summary = item.summary !== null && item.summary.trim() !== `` ? item.summary.trim() : undefined;
    const opening = body === `` ? undefined : openingOf(body);
    const dek = summary ?? (opening !== undefined && opening !== record.headline.trim() ? opening : undefined);
    const fullBody = kind === `article` && body.length >= READ_HERE_CHARS ? body : undefined;
    const firstMedia = media[0];
    return {
        kind,
        face: faceOf(item, source),
        repostedBy: reposter(item, source),
        seal: sealOf(item.proof),
        when: record.datePublished === undefined ? item.fetchedAt : Date.parse(record.datePublished),
        href,
        discussion: webOnly(record.discussionUrl),
        domain: domainOf(href),
        headline: record.headline.trim(),
        text: kind === `post` ? postText : body,
        dek,
        dekByCurator: summary !== undefined,
        body: fullBody,
        readingMinutes: fullBody === undefined ? undefined : Math.max(1, Math.round(words(fullBody) / READING_WPM)),
        media,
        thumbnail: firstMedia === undefined ? undefined : pictureOf(firstMedia.thumbnailUrl ?? firstMedia.contentUrl),
        shared: record.sharedContent,
        sensitive: record.contentRating === `sensitive`,
        labels: item.labels,
    };
};

// LINKS IN UNTRUSTED TEXT: the text split into plain runs and http(s) addresses, an address shown without its scheme
// and shortened, its trailing punctuation left as text. Nothing else (no markup, no mentions) is interpreted.
export type Segment = { readonly kind: `text`; readonly text: string } | { readonly kind: `link`; readonly href: string; readonly label: string };
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/giu;
const TRAILING = /[.,;:!?)\]}'"»]+$/u;
// A link's label never hides where it goes: the host is shown whole (as the browser parses it, so a look-alike Unicode
// name shows its punycode), only the path is shortened, and direction controls that could reorder what is read are
// dropped.
const DIRECTION_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const readablePath = (url: URL): string => {
    const raw = `${url.pathname === `/` ? `` : url.pathname}${url.search}${url.hash}`;
    try {
        return decodeURI(raw).replaceAll(DIRECTION_CONTROLS, ``);
    } catch {
        // allow(silent-catch): a path that does not decode is shown as it was written
        return raw;
    }
};
export const linkLabel = (href: string, limit = 36): string => {
    let url: URL;
    try {
        url = new URL(href);
    } catch {
        // allow(silent-catch): not an address; segmentsOf never links one, this only names it
        return href.replaceAll(DIRECTION_CONTROLS, ``);
    }
    const host = url.hostname.replace(/^www\./u, ``);
    const path = readablePath(url);
    const room = limit - host.length;
    return path.length <= room ? `${host}${path}` : `${host}${path.slice(0, Math.max(1, room - 1))}…`;
};
export const segmentsOf = (text: string): Segment[] => {
    const segments: Segment[] = [];
    let last = 0;
    for (const match of text.matchAll(URL_IN_TEXT)) {
        const start = match.index;
        let href = match[0];
        const trailing = TRAILING.exec(href)?.[0] ?? ``;
        href = href.slice(0, href.length - trailing.length);
        if (start > last) {
            segments.push({ kind: `text`, text: text.slice(last, start) });
        }
        if (webOnly(href) === undefined) {
            segments.push({ kind: `text`, text: href });
        } else {
            segments.push({ kind: `link`, href, label: linkLabel(href) });
        }
        last = start + href.length;
    }
    if (last < text.length) {
        segments.push({ kind: `text`, text: text.slice(last) });
    }
    return segments;
};

// The paragraphs of a plain-text article body, for reading it in place.
export const paragraphsOf = (text: string): string[] =>
    text
        .split(/\n\s*\n|\n/u)
        .map((part) => part.trim())
        .filter(Boolean);
