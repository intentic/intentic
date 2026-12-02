import { Parser } from "htmlparser2";
import { z } from "zod";
import type { BridgeItem, NetworkRecord } from "../records.js";
import { hostOf, isoDate, plain, recordOf, webUrl } from "./normalize.js";

interface XmlNode { name: string; attrs: Record<string, string>; text: string; children: XmlNode[] }
const children = (node: XmlNode, name: string): XmlNode[] => node.children.filter((child) => child.name === name);
const value = (node: XmlNode, name: string): string | undefined => children(node, name)[0]?.text.trim() || undefined;

const xmlTree = (xml: string): XmlNode => {
    const root: XmlNode = { name: "root", attrs: {}, text: "", children: [] };
    const stack = [root];
    const parser = new Parser({
        onopentag(name, attrs) {
            if (stack.length > 64) {throw new Error("Feed XML is too deeply nested");}
            const node = { name, attrs, text: "", children: [] };
            stack.at(-1)!.children.push(node);
            stack.push(node);
        },
        ontext(text) { stack.at(-1)!.text += text; },
        onclosetag() { if (stack.length > 1) { const node = stack.pop()!; stack.at(-1)!.text += node.text; } },
    }, { xmlMode: true, decodeEntities: true });
    parser.end(xml);
    return root;
};

type Publisher = NonNullable<NetworkRecord["publisher"]>;
// The feed's own name, home page and face: the publication each of its items appeared in.
const publisherOf = (title: string | undefined, url: string | undefined, logo: string | undefined, sourceUrl: string): Publisher =>
    ({ "@type": "Organization", name: title || hostOf(url ?? sourceUrl), url, logo });
const proofOf = (sourceUrl: string): BridgeItem["proof"] => ({ status: "unsigned", scheme: "https", via: hostOf(sourceUrl), checks: [] });

// The first picture an item's HTML shows, resolved against the item's own page; a tracking pixel is no picture.
const firstImage = (html: string | undefined, base: string): string | undefined => {
    if (!html) {return undefined;}
    let found: string | undefined;
    const parser = new Parser({
        onopentag(name, attrs) {
            if (found === undefined && name === "img" && attrs["width"] !== "1" && attrs["height"] !== "1") {found = webUrl(attrs["src"], base);}
        },
    }, { decodeEntities: true });
    parser.end(html);
    return found;
};
// Words a reader would read: the body's plain text without its addresses.
const wordCount = (html: string): number => plain(html).replaceAll(/https?:\/\/\S+/gu, " ").split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
const THIN_WORDS = 12;
// An aggregator's body that only points at the discussion (Lobsters' "Comments", hnrss's "Article URL: … Points: …") says
// nothing the card does not; an item with a discussion link and fewer than twelve words of its own carries no body.
const bodyOf = (body: string, discussion: string | undefined): string | undefined => (discussion !== undefined && wordCount(body) < THIN_WORDS ? undefined : body);
// The discussion page, unless it is the record's own page (Ars Technica's `#comments`).
const discussionOf = (discussion: string | undefined, url: string | undefined): string | undefined => {
    if (discussion === undefined || url === undefined) {return discussion;}
    return new URL(discussion).href.replace(/#.*$/u, "") === new URL(url).href.replace(/#.*$/u, "") ? undefined : discussion;
};

const JsonAuthor = z.looseObject({ name: z.string().optional(), url: z.string().optional() });
const JsonFeed = z.looseObject({
    version: z.string().startsWith("https://jsonfeed.org/version/"), language: z.string().optional(),
    title: z.string().optional(), home_page_url: z.string().optional(), icon: z.string().optional(), favicon: z.string().optional(),
    authors: z.array(JsonAuthor).optional(), author: JsonAuthor.optional(),
    items: z.array(z.looseObject({ id: z.string(), url: z.string().optional(), title: z.string().optional(), content_text: z.string().optional(), content_html: z.string().optional(), summary: z.string().optional(), date_published: z.string().optional(), image: z.string().optional(), banner_image: z.string().optional(), tags: z.array(z.string()).optional(), authors: z.array(JsonAuthor).optional(), author: JsonAuthor.optional() })),
});

type JsonFeedAuthor = z.infer<typeof JsonAuthor>;
const jsonAuthorOf = (author: JsonFeedAuthor | undefined) => (author ? { "@type": "Person" as const, name: author.name ?? "", url: webUrl(author.url) } : undefined);

const jsonFeedItems = (body: string, sourceUrl: string): BridgeItem[] => {
    const feed = JsonFeed.parse(JSON.parse(body));
    const publisher = publisherOf(feed.title, webUrl(feed.home_page_url, sourceUrl), webUrl(feed.icon ?? feed.favicon, sourceUrl), sourceUrl);
    return feed.items.slice(0, 100).map((entry) => {
        const url = webUrl(entry.url, sourceUrl);
        const content = entry.content_text ?? entry.content_html ?? entry.summary ?? "";
        const named = [webUrl(entry.image, url ?? sourceUrl), webUrl(entry.banner_image, url ?? sourceUrl)].filter((image) => image !== undefined);
        const shown = named.length > 0 ? undefined : firstImage(entry.content_html, url ?? sourceUrl);
        return { nativeId: entry.id, nativeUrl: url, proof: proofOf(sourceUrl), record: recordOf("rss", {
            "@type": "BlogPosting", headline: entry.title ?? plain(content).slice(0, 160), articleBody: content, url,
            datePublished: isoDate(entry.date_published), author: jsonAuthorOf(entry.authors?.[0] ?? entry.author ?? feed.authors?.[0] ?? feed.author),
            publisher, isBasedOn: [sourceUrl, entry.id], inLanguage: feed.language, keywords: entry.tags, image: shown === undefined ? named : [shown],
        }) };
    });
};

// One RSS item or Atom entry; `feed` is the Atom feed it sits in, `channel` the RSS channel.
interface XmlContext { readonly feed: XmlNode | undefined; readonly channel: XmlNode | undefined; readonly sourceUrl: string; readonly publisher: Publisher }

const atomLink = (node: XmlNode, rel: string): XmlNode | undefined => children(node, "link").find((link) => (link.attrs["rel"] || "alternate") === rel);

const xmlLink = (entry: XmlNode, { feed, sourceUrl }: XmlContext): string | undefined =>
    webUrl(feed ? atomLink(entry, "alternate")?.attrs["href"] : value(entry, "link"), sourceUrl);

// RSS `<comments>`, or Atom's `link rel="replies"` (its HTML page first, when it names several).
const xmlDiscussion = (entry: XmlNode, { feed, sourceUrl }: XmlContext): string | undefined => {
    if (!feed) {return webUrl(value(entry, "comments"), sourceUrl);}
    const replies = children(entry, "link").filter((link) => link.attrs["rel"] === "replies");
    return webUrl((replies.find((link) => link.attrs["type"] === "text/html") ?? replies[0])?.attrs["href"], sourceUrl);
};

const xmlAuthor = (entry: XmlNode, { feed }: XmlContext) => {
    const node = children(entry, "author")[0] ?? (feed ? children(feed, "author")[0] : undefined);
    const name = (node && (value(node, "name") ?? node.text.trim())) ?? value(entry, "dc:creator");
    return name ? { "@type": "Person" as const, name, url: node ? webUrl(value(node, "uri")) : undefined } : undefined;
};

const isImage = (node: XmlNode): boolean => node.attrs["medium"] === "image" || node.attrs["type"]?.startsWith("image/") === true;
const urlsOf = (nodes: readonly XmlNode[], base: string): string[] => nodes.flatMap((node) => { const url = webUrl(node.attrs["url"], base); return url ? [url] : []; });
// The item's pictures, best first and one kind only, so a card does not show one picture in three sizes: Media RSS images
// and image enclosures; else the thumbnails (a video's included); else the first picture its HTML shows.
const xmlImages = (entry: XmlNode, bodies: readonly (string | undefined)[], base: string): string[] => {
    const groups = [entry, ...children(entry, "media:group")];
    const contents = groups.flatMap((node) => children(node, "media:content"));
    const full = urlsOf([...contents.filter(isImage), ...children(entry, "enclosure").filter((node) => node.attrs["type"]?.startsWith("image/"))], base);
    if (full.length > 0) {return full;}
    const thumbnails = urlsOf([...groups, ...contents].flatMap((node) => children(node, "media:thumbnail")), base);
    if (thumbnails.length > 0) {return thumbnails;}
    const shown = bodies.map((body) => firstImage(body, base)).find((image) => image !== undefined);
    return shown === undefined ? [] : [shown];
};

const xmlItem = (entry: XmlNode, context: XmlContext): BridgeItem => {
    const { feed, channel, sourceUrl, publisher } = context;
    const url = xmlLink(entry, context);
    const bodies = ["content:encoded", "content", "description", "summary"].map((name) => value(entry, name));
    const body = bodies.find((text) => text !== undefined) ?? "";
    const published = value(entry, "pubDate") ?? value(entry, "published") ?? value(entry, "updated");
    const nativeId = value(entry, feed ? "id" : "guid") ?? url ?? `${value(entry, "title") ?? ""}:${published ?? plain(body).slice(0, 200)}`;
    const discussion = xmlDiscussion(entry, context);
    return { nativeId, nativeUrl: url, proof: proofOf(sourceUrl), record: recordOf("rss", {
        "@type": "Article", headline: value(entry, "title") ?? plain(body).slice(0, 160), articleBody: bodyOf(body, discussion), url,
        datePublished: isoDate(published), author: xmlAuthor(entry, context), publisher, discussionUrl: discussionOf(discussion, url),
        isBasedOn: [sourceUrl, nativeId], inLanguage: feed?.attrs["xml:lang"] ?? (channel ? value(channel, "language") : undefined),
        keywords: children(entry, "category").map((tag) => tag.attrs["term"] ?? tag.text),
        image: xmlImages(entry, bodies, url ?? sourceUrl),
    }) };
};

// RSS: the channel's title, link and `<image><url>`; Atom: the feed's title, alternate link and icon (else logo).
const xmlPublisher = (feed: XmlNode | undefined, channel: XmlNode | undefined, sourceUrl: string): Publisher => {
    if (feed) {
        return publisherOf(value(feed, "title"), webUrl(atomLink(feed, "alternate")?.attrs["href"], sourceUrl), webUrl(value(feed, "icon") ?? value(feed, "logo"), sourceUrl), sourceUrl);
    }
    const image = channel ? children(channel, "image")[0] : undefined;
    return publisherOf(channel ? value(channel, "title") : undefined, webUrl(channel ? value(channel, "link") : undefined, sourceUrl), image ? webUrl(value(image, "url"), sourceUrl) : undefined, sourceUrl);
};

export const parseFeed = (body: string, sourceUrl: string): BridgeItem[] => {
    if (body.trimStart().startsWith("{")) {
        return jsonFeedItems(body, sourceUrl);
    }
    const tree = xmlTree(body);
    const feed = children(tree, "feed")[0];
    const channel = children(children(tree, "rss")[0] ?? tree, "channel")[0];
    const container = feed ?? channel;
    if (container === undefined) {
        throw new Error("Expected RSS 2.0, Atom or JSON Feed");
    }
    const publisher = xmlPublisher(feed, channel, sourceUrl);
    return children(container, feed ? "entry" : "item").slice(0, 100).map((entry) => xmlItem(entry, { feed, channel, sourceUrl, publisher }));
};
