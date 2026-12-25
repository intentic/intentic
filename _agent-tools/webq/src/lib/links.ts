/* Link harvesting for the crawler, off the ORIGINAL tree — pruning strips navigation, and navigation is exactly where a site's structure lives. */
import { escapeRegExp } from "@intentic/base/escape";
import { attr, elementsByTag, type Node, textOf } from "./dom.js";

export interface Link {
    readonly url: string;
    readonly text: string;
}

export const extractLinks = (root: Node, baseUrl: string): Link[] => {
    const seen = new Map<string, Link>();
    for (const anchor of elementsByTag(root, "a")) {
        const url = normalizeUrl(attr(anchor, "href"), baseUrl);
        if (url === undefined) {
            continue;
        }
        const existing = seen.get(url);
        const text = textOf(anchor).slice(0, 200);
        if (existing === undefined || (existing.text === "" && text !== "")) {
            seen.set(url, { url, text });
        }
    }
    return [...seen.values()];
};

export const normalizeUrl = (raw: string | undefined, base?: string): string | undefined => {
    if (raw === undefined || raw.trim() === "") {
        return undefined;
    }
    try {
        const url = base === undefined ? new URL(raw.trim()) : new URL(raw.trim(), base);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return undefined;
        }
        url.hash = "";
        return url.href;
    } catch {
        return undefined;
    }
};

export const sameOrigin = (a: string, b: string): boolean => {
    try {
        return new URL(a).origin === new URL(b).origin;
    } catch {
        return false;
    }
};

/** A pattern where only `*` is special, as a regular expression's source: robots.txt rules and the crawl's URL filters. */
export const globSource = (pattern: string): string => pattern.split("*").map(escapeRegExp).join(".*");
