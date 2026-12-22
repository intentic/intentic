import { Parser } from "htmlparser2";
import { RecordSchema, WebUrlSchema, type NetworkRecord } from "../records.js";

export const plain = (html: string, limit = 100000): string => {
    let result = "";
    let hidden = 0;
    const parser = new Parser({
        onopentag(name) {
            if (["script", "style", "template"].includes(name)) {
                hidden++;
            } else if (hidden === 0 && ["p", "div", "br", "li"].includes(name)) {
                result += "\n";
            }
        },
        onclosetag(name) {
            if (["script", "style", "template"].includes(name) && hidden > 0) {
                hidden--;
            }
        },
        ontext(text) {
            if (hidden === 0 && result.length < limit) {
                result += text;
            }
        },
    }, { decodeEntities: true });
    parser.end(html);
    return result.replaceAll(/\n{3,}/gu, "\n\n").trim().slice(0, limit);
};
export const webUrl = (input: string | undefined, base?: string): string | undefined => {
    if (!input) {return undefined;}
    // allow(silent-catch): an address that does not parse is no link; the record keeps none
    try { const result = WebUrlSchema.safeParse(new URL(input, base).href); return result.success ? result.data : undefined; } catch { return undefined; }
};
export const isoDate = (value: string | number | undefined): string | undefined => {
    if (value === undefined) {return undefined;}
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
};
type Defaulted = "keywords" | "image";
type Author = NonNullable<NetworkRecord["author"]>;
const authorOf = (author: Author | undefined): Author | undefined => (author ? { ...author, name: plain(author.name, 500), alternateName: author.alternateName === undefined ? undefined : plain(author.alternateName, 500) } : undefined);
const optionalPlain = (text: string | undefined, limit: number): string | undefined => (text === undefined ? undefined : plain(text, limit) || undefined);
// Every text a record carries reaches the store without markup, whatever the bridge read it from.
export const recordOf = (bridge: string, input: Omit<NetworkRecord, "@context" | "sdPublisher" | Defaulted> & Partial<Pick<NetworkRecord, Defaulted>>): NetworkRecord => RecordSchema.parse({
    ...input,
    "@context": "https://schema.org",
    sdPublisher: { "@type": "SoftwareApplication", name: `intentic.network/${bridge}` },
    headline: plain(input.headline, 1000),
    text: input.text === undefined ? undefined : plain(input.text),
    articleBody: input.articleBody === undefined ? undefined : plain(input.articleBody),
    author: authorOf(input.author),
    publisher: input.publisher ? { ...input.publisher, name: plain(input.publisher.name, 500) } : undefined,
    sharedContent: input.sharedContent
        ? { ...input.sharedContent, headline: optionalPlain(input.sharedContent.headline, 1000), text: optionalPlain(input.sharedContent.text, 10000), author: authorOf(input.sharedContent.author) }
        : undefined,
    keywords: input.keywords?.slice(0, 50).map((word) => plain(word, 100)),
    image: [...new Set(input.image ?? [])].filter((url) => webUrl(url)).slice(0, 10),
    // Left out when there is none, as the publisher's records leave it (records.ts says why).
    associatedMedia: input.associatedMedia?.length ? input.associatedMedia.slice(0, 10).map((media) => ({ ...media, caption: optionalPlain(media.caption, 2000) })) : undefined,
});
// The host a record came through, for a proof's `via`.
export const hostOf = (address: string): string => {
    try {
        return new URL(address).host;
    } catch {
        // allow(silent-catch): an address that does not parse names no host; the proof says the address as given
        return address.slice(0, 500);
    }
};
