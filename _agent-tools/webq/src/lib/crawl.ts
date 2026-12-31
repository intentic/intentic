// Bounded crawl: BFS by default, best-first once a query scores anchor/URL word overlap (best-first and pruning follow
// crawl4ai, Apache-2.0). Caps (max-pages, depth, robots.txt) are a contract: everything skipped returns as a per-reason
// count. Shares `webq fetch`'s page pipeline and cache.
import { setTimeout as sleep } from "node:timers/promises";
import { errorMessage } from "@intentic/base/errors";
import { tokenize } from "./bm25.js";
import { closeBrowser } from "./browser.js";
import { httpText } from "./http.js";
import { globSource, normalizeUrl } from "./links.js";
import { saveIndex, savePage, type IndexEntry } from "./output.js";
import { fetchPage, type FetchPageOptions } from "./page.js";
import { EVERYTHING_ALLOWED, isAllowed, parseRobots } from "./robots.js";
import { fetchSitemapUrls } from "./sitemap.js";

export interface CrawlOptions extends FetchPageOptions {
    readonly maxPages: number;
    readonly maxDepth: number;
    readonly concurrency: number;
    /** Off only when the caller explicitly takes responsibility (--ignore-robots). */
    readonly robots: boolean;
    readonly sitemap: boolean;
    readonly external: boolean;
    /** Substring (or *-glob) filters over the URL; include must match when given, exclude must not. */
    readonly include?: string[] | undefined;
    readonly exclude?: string[] | undefined;
    readonly delayMs: number;
    readonly outDir: string;
}

export interface CrawlPageReport extends IndexEntry {
    readonly source: string;
    readonly notes: string[];
}

export interface CrawlReport {
    readonly pages: CrawlPageReport[];
    readonly skipped: Record<string, number>;
    // Each page counted under `skipped.errors`, with what failed: a count alone cannot tell a flaky site from a full disk.
    readonly failures: ReadonlyArray<{ readonly url: string; readonly reason: string }>;
    readonly indexMarkdown: string;
    readonly indexJson: string;
    readonly sitemapCapped: boolean;
}

interface Candidate {
    readonly url: string;
    readonly depth: number;
    readonly score: number;
    readonly order: number;
}

const MAX_CRAWL_DELAY_MS = 10_000;

export const crawl = async (startUrl: string, options: CrawlOptions): Promise<CrawlReport> => {
    const { maxPages, maxDepth } = options;
    const concurrency = Math.max(1, options.concurrency);
    const queryTerms = options.query === undefined ? [] : [...new Set(tokenize(options.query))];
    const skipped = { robots: 0, offsite: 0, filtered: 0, "beyond-depth": 0, "beyond-cap": 0, "http-errors": 0, errors: 0 };

    // A missing robots.txt allows everything; an unreachable site fails loudly on the first page fetch instead.
    const startOrigin = new URL(startUrl).origin;
    const robotsText = options.robots ? await httpText(`${startOrigin}/robots.txt`, Math.min(options.timeoutMs, 10_000)) : undefined;
    const robots = robotsText === undefined ? EVERYTHING_ALLOWED : parseRobots(robotsText);
    const delayMs = Math.max(options.delayMs, Math.min((robots.crawlDelayS ?? 0) * 1000, MAX_CRAWL_DELAY_MS));
    const matchesFilter = compileFilter(options.include, options.exclude);

    const taken = new Set<string>();
    const pending = new Map<string, Candidate>();
    const frontier = new CandidateHeap();
    let order = 0;
    const admit = (raw: string | undefined, depth: number, anchorText: string): void => {
        const url = normalizeUrl(raw);
        if (url === undefined || taken.has(url)) {
            return;
        }
        const parsed = parsedUrl(url);
        const path = parsed === undefined ? url : `${parsed.pathname}${parsed.search}`;
        const queued = pending.get(url);
        if (queued !== undefined) {
            // A URL reached through a better link (real anchor text) can promote a candidate the sitemap seeded blind.
            const score = scoreCandidate(path, anchorText, depth, queryTerms);
            if (score > queued.score) {
                const promoted = { ...queued, score, depth: Math.min(queued.depth, depth) };
                pending.set(url, promoted);
                frontier.push(promoted);
            }
            return;
        }
        if (!options.external && parsed?.origin !== startOrigin) {
            skipped.offsite += 1;
            return;
        }
        if (!matchesFilter(url)) {
            skipped.filtered += 1;
            return;
        }
        if (!isAllowed(robots, path)) {
            skipped.robots += 1;
            return;
        }
        if (depth > maxDepth) {
            skipped["beyond-depth"] += 1;
            return;
        }
        const candidate: Candidate = { url, depth, score: scoreCandidate(path, anchorText, depth, queryTerms), order: order++ };
        pending.set(url, candidate);
        frontier.push(candidate);
    };

    admit(startUrl, 0, "");
    let sitemapCapped = false;
    if (options.sitemap) {
        const seed = await fetchSitemapUrls(startUrl, robots.sitemaps, (url) => httpText(url, options.timeoutMs));
        sitemapCapped = seed.capped;
        for (const url of seed.urls) {
            admit(url, 1, "");
        }
    }

    const pages: CrawlPageReport[] = [];
    const failures: { url: string; reason: string }[] = [];
    const fetchedAt = new Date();
    let inFlight = 0;
    let landed = 0;

    // The delay is between requests, however many pages are in flight: each takes the next free moment.
    let nextStart = 0;
    const myTurn = async (): Promise<void> => {
        const start = Math.max(Date.now(), nextStart);
        nextStart = start + delayMs;
        await sleep(start - Date.now());
    };

    // Works the best candidate until the frontier is idle or the cap is hit; the rest then count as beyond-cap.
    await new Promise<void>((resolve) => {
        const pump = (): void => {
            if (landed >= maxPages || (pending.size === 0 && inFlight === 0)) {
                if (inFlight === 0) {
                    skipped["beyond-cap"] += landed >= maxPages ? pending.size : 0;
                    resolve();
                }
                return;
            }
            // Start query crawls with one page so anchor scores exist before fan-out.
            const width = queryTerms.length > 0 && landed === 0 ? 1 : concurrency;
            while (inFlight < width && pending.size > 0 && landed + inFlight < maxPages) {
                const next = takeBest(pending, frontier);
                taken.add(next.url);
                inFlight += 1;
                void workOne(next).finally(() => {
                    inFlight -= 1;
                    pump();
                });
            }
        };
        const workOne = async (candidate: Candidate): Promise<void> => {
            try {
                await myTurn();
                const page = await fetchPage(candidate.url, options);
                // A 4xx/5xx is a broken link, not a page: counted but never written to the index.
                if (page.status >= 400) {
                    skipped["http-errors"] += 1;
                    return;
                }
                const saved = await savePage(options.outDir, page, fetchedAt);
                landed += 1;
                pages.push({
                    url: candidate.url,
                    title: page.meta.title,
                    path: saved.path,
                    tokens: saved.tokens,
                    depth: candidate.depth,
                    source: page.source,
                    notes: page.notes,
                });
                for (const link of page.links) {
                    admit(link.url, candidate.depth + 1, link.text);
                }
            } catch (error) {
                skipped.errors += 1;
                failures.push({ url: candidate.url, reason: errorMessage(error).split("\n")[0] ?? "" });
            }
        };
        pump();
    });

    await closeBrowser();
    const index = await saveIndex(options.outDir, startUrl, pages, skipped);
    return { pages, skipped, failures, indexMarkdown: index.markdownPath, indexJson: index.jsonPath, sitemapCapped };
};

const better = (a: Candidate, b: Candidate): boolean => a.score > b.score || (a.score === b.score && a.order < b.order);

// Binary max-heap over `(score desc, order asc)`. What is in it never changes, or its order would be lost: a promoted
// candidate goes in again beside its old self, which is skipped when it comes out.
class CandidateHeap {
    private readonly items: Candidate[] = [];

    push(candidate: Candidate): void {
        this.items.push(candidate);
        let at = this.items.length - 1;
        while (at > 0) {
            const parent = (at - 1) >> 1;
            if (!better(this.items[at]!, this.items[parent]!)) {
                break;
            }
            [this.items[at], this.items[parent]] = [this.items[parent]!, this.items[at]!];
            at = parent;
        }
    }

    pop(): Candidate | undefined {
        const top = this.items[0];
        const last = this.items.pop();
        if (this.items.length > 0 && last !== undefined) {
            this.items[0] = last;
            let at = 0;
            for (;;) {
                const left = 2 * at + 1;
                let best = at;
                if (left < this.items.length && better(this.items[left]!, this.items[best]!)) {
                    best = left;
                }
                if (left + 1 < this.items.length && better(this.items[left + 1]!, this.items[best]!)) {
                    best = left + 1;
                }
                if (best === at) {
                    break;
                }
                [this.items[at], this.items[best]] = [this.items[best]!, this.items[at]!];
                at = best;
            }
        }
        return top;
    }
}

const takeBest = (pending: Map<string, Candidate>, frontier: CandidateHeap): Candidate => {
    for (;;) {
        const candidate = frontier.pop();
        if (candidate === undefined) {
            throw new Error("crawl frontier emptied while pending candidates remained");
        }
        if (pending.get(candidate.url) === candidate) {
            pending.delete(candidate.url);
            return candidate;
        }
    }
};

// Without a query this is plain BFS (depth only). With one, a link whose anchor text or URL echoes the query's words is
// visited before its siblings.
const scoreCandidate = (path: string, anchorText: string, depth: number, queryTerms: string[]): number => {
    if (queryTerms.length === 0) {
        return -depth;
    }
    const haystack = new Set(tokenize(`${anchorText} ${path.replaceAll(/[/\-_.]/g, " ")}`));
    const overlap = queryTerms.filter((term) => haystack.has(term)).length / queryTerms.length;
    return overlap - depth * 0.05;
};

const compileMatcher = (pattern: string): ((url: string) => boolean) => {
    if (!pattern.includes("*")) {
        return (url) => url.includes(pattern);
    }
    const regex = new RegExp(globSource(pattern));
    return (url) => regex.test(url);
};

const compileFilter = (include: string[] | undefined, exclude: string[] | undefined): ((url: string) => boolean) => {
    const inc = (include ?? []).map(compileMatcher);
    const exc = (exclude ?? []).map(compileMatcher);
    return (url) => (inc.length === 0 || inc.some((test) => test(url))) && !exc.some((test) => test(url));
};

const parsedUrl = (url: string): URL | undefined => {
    try {
        return new URL(url);
    } catch {
        return undefined;
    }
};
