// One URL to one PageResult: cache first, static HTTP second, Chromium only for an empty-looking app shell (or forced).
// Result carries its own honesty: source, prune share, query-filter outcome and every degradation as a note; a silent
// fallback would read as the whole page.
import { neutralizeOutsideText } from "@intentic/base/outside-text";
import { bm25Rank } from "./bm25.js";
import { chromiumAvailable, renderPage } from "./browser.js";
import { type CacheEntry, cacheRead, cacheWrite } from "./cache.js";
import { bodyOf, type Document, type Element, elementsByTag, metaOf, type PageMeta, parseHtml, remove, textOf, walk } from "./dom.js";
import { httpFetch } from "./http.js";
import { extractLinks, type Link } from "./links.js";
import { renderMarkdown } from "./markdown.js";
import { pruneTree } from "./prune.js";

export type BrowserMode = "auto" | "never" | "force";

/** `--browser force` asked for a render this image has no Chromium for. */
export class BrowserMissing extends Error {}

export interface FetchPageOptions {
    readonly raw: boolean;
    readonly query?: string | undefined;
    readonly browser: BrowserMode;
    /** Cache freshness window in seconds; 0 means bypass reads (a write still lands). */
    readonly maxAgeS: number;
    readonly timeoutMs: number;
    readonly threshold?: number | undefined;
    /** Whether to harvest `<a href>` links off the raw tree (needed for crawls; skipped on single-page fetch). */
    readonly extractLinks?: boolean | undefined;
}

export interface PageResult {
    readonly url: string;
    readonly finalUrl: string;
    readonly status: number;
    readonly contentType: string;
    readonly markdown: string;
    readonly meta: PageMeta;
    readonly links: Link[];
    readonly source: "cache" | "network" | "browser";
    /** Share of text mass fit-pruning removed, when it ran. */
    readonly prunedShare: number | undefined;
    readonly notes: string[];
}

export const fetchPage = async (url: string, options: FetchPageOptions): Promise<PageResult> => {
    const { maxAgeS, timeoutMs } = options;
    const notes: string[] = [];

    let acquired = options.browser === "force" ? undefined : await acquireStatic(url, maxAgeS, timeoutMs, notes);
    if (acquired === undefined || (options.browser !== "never" && looksLikeAppShell(acquired.doc, acquired.body))) {
        const rendered = await acquireBrowser(url, maxAgeS, timeoutMs, notes);
        if (rendered !== undefined) {
            acquired = rendered;
        } else if (acquired === undefined) {
            throw new BrowserMissing("browser rendering unavailable (no Chromium in this image) and --browser force was asked for");
        }
    }
    const { doc, body, finalUrl, status, contentType, source } = acquired;

    if (!isHtml(contentType)) {
        return {
            url,
            finalUrl,
            status,
            contentType,
            markdown: neutralizeOutsideText(nonHtmlMarkdown(acquired.rawBody, contentType, notes)),
            meta: { title: url, description: undefined, lang: undefined },
            links: [],
            source,
            prunedShare: undefined,
            notes,
        };
    }

    // Read before pruning mutates the tree: navigation is chrome to the reader, structure to the crawler.
    const rawMeta = metaOf(doc);
    const meta: PageMeta = {
        title: neutralizeOutsideText(rawMeta.title),
        description: rawMeta.description === undefined ? undefined : neutralizeOutsideText(rawMeta.description),
        lang: rawMeta.lang,
    };
    const links = options.extractLinks === false ? [] : extractLinks(doc, finalUrl);

    let prunedShare: number | undefined;
    if (body !== undefined && !options.raw) {
        prunedShare = pruneTree(body, options.threshold);
    }
    if (body !== undefined && options.query !== undefined && options.query !== "") {
        notes.push(applyQueryFilter(body, options.query));
    }
    // Neutralized here: stdout rides the daemon's untrusted wrapper, but a saved file is read back unwrapped.
    const markdown = body === undefined ? "" : neutralizeOutsideText(renderMarkdown(body, { baseUrl: finalUrl }));
    return { url, finalUrl, status, contentType, markdown, meta, links, source, prunedShare, notes };
};

interface Acquired {
    readonly doc: Document;
    readonly body: Element | undefined;
    readonly rawBody: string;
    readonly finalUrl: string;
    readonly status: number;
    readonly contentType: string;
    readonly source: "cache" | "network" | "browser";
}

const acquireStatic = async (url: string, maxAgeS: number, timeoutMs: number, notes: string[]): Promise<Acquired> => {
    const cached = await cacheRead(url, "static", maxAgeS);
    let entry = cached;
    if (entry === undefined) {
        entry = { url, ...(await httpFetch(url, timeoutMs)), mode: "static", fetchedAt: Date.now() };
        await cacheWrite(entry);
    }
    if (entry.truncated === true) {
        notes.push("byte cap hit mid-body: this page is cut short");
    }
    return parsed(entry, cached === undefined ? "network" : "cache");
};

const acquireBrowser = async (url: string, maxAgeS: number, timeoutMs: number, notes: string[]): Promise<Acquired | undefined> => {
    let entry = await cacheRead(url, "browser", maxAgeS);
    if (entry === undefined) {
        if (!(await chromiumAvailable())) {
            notes.push("page looks JS-rendered but this image has no Chromium (browser feature pack): static HTML served best-effort");
            return undefined;
        }
        const { finalUrl, html } = await renderPage(url, timeoutMs);
        entry = { url, finalUrl, status: 200, contentType: "text/html", body: html, mode: "browser", fetchedAt: Date.now() };
        await cacheWrite(entry);
    }
    return parsed(entry, "browser");
};

const parsed = ({ body, finalUrl, status, contentType }: CacheEntry, source: Acquired["source"]): Acquired => {
    const doc = parseHtml(isHtml(contentType) ? body : "");
    return { doc, body: bodyOf(doc), rawBody: body, finalUrl, status, contentType, source };
};

const isHtml = (contentType: string): boolean => contentType === "" || /text\/html|application\/xhtml/i.test(contentType);

// JS-shell tell: almost no text next to scripts meant to produce some. Thresholded on text, not framework fingerprints,
// which age.
const looksLikeAppShell = (doc: Document, body: Element | undefined): boolean => {
    if (body === undefined) {
        return false;
    }
    const text = textOf(body);
    if (text.length >= 200) {
        return false;
    }
    return elementsByTag(doc, "script").length > 0;
};

const nonHtmlMarkdown = (rawBody: string, contentType: string, notes: string[]): string => {
    if (/json/i.test(contentType)) {
        return `\`\`\`json\n${rawBody.trim()}\n\`\`\`\n`;
    }
    if (/xml/i.test(contentType)) {
        return `\`\`\`xml\n${rawBody.trim()}\n\`\`\`\n`;
    }
    if (/^text\//i.test(contentType)) {
        return `${rawBody.trim()}\n`;
    }
    notes.push(`unsupported content type ${contentType.split(";")[0] ?? contentType}: no markdown produced`);
    return "";
};

// Blocks a query filter may drop; headings stay put so the survivors keep their skeleton.
const FILTERABLE = new Set(["p", "li", "pre", "table", "blockquote", "dd"]);

const applyQueryFilter = (body: Element, query: string): string => {
    const candidates: Element[] = [];
    walk(body, (el) => {
        if (FILTERABLE.has(el.tagName) && !hasFilterableAncestorWithin(el, body)) {
            candidates.push(el);
        }
    });
    const ranked = bm25Rank(candidates, (el) => textOf(el), query);
    const keep = new Set(ranked.map((entry) => entry.block));
    // Almost no match would erase the page; keep everything rather than three coincidentally matching sentences.
    if (keep.size < Math.min(3, candidates.length)) {
        return `query matched too little (${keep.size}/${candidates.length} blocks): kept the whole page`;
    }
    for (const candidate of candidates) {
        if (!keep.has(candidate)) {
            remove(candidate);
        }
    }
    return `query kept ${keep.size}/${candidates.length} blocks`;
};

// Only top-most filterable blocks compete; a <li> inside a kept <table> cell must not be scored (and possibly removed)
// twice.
const hasFilterableAncestorWithin = (el: Element, root: Element): boolean => {
    let parent = el.parentNode;
    while (parent !== null && parent !== root) {
        if ("tagName" in parent && FILTERABLE.has(parent.tagName)) {
            return true;
        }
        parent = "parentNode" in parent && parent.parentNode !== undefined ? parent.parentNode : null;
    }
    return false;
};
