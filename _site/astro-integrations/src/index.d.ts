import type { AstroIntegration } from "astro";

export interface LlmsTextSection {
    label: string;
    /** Canonical pathnames, in reading order. */
    paths: string[];
    /** A shorter title and line per pathname, in place of the page's <title> and meta description. */
    short?: Record<string, { title: string; line: string }>;
}

export interface LlmsTextOptions {
    name: string;
    /** One line, rendered as the llms.txt blockquote. */
    summary: string;
    details?: string;
    /** Grouping and order for the index; anything built but unlisted lands under "More". */
    sections?: LlmsTextSection[];
    /**
     * A short /llms.txt for agents that read it whole: these sections, then links to the full index (written to
     * /llms-index.txt instead) and to /llms-full.txt. `details` falls back to the top-level one.
     */
    compact?: { details?: string; sections: LlmsTextSection[] };
}

/** Write /llms.txt, /llms-full.txt (and /llms-index.txt with `compact`) and a Markdown mirror of every indexable page. */
export function llmsText(options: LlmsTextOptions): AstroIntegration;

/** ISO `lastmod` for a sitemap URL from git history, or null if unavailable. */
export function lastModForUrl(url: string): string | null;

/** The absolute URL of a page's OpenGraph card, which `ogImages` (the `./og-images` entry) draws there. */
export function ogImageUrl(pageUrl: URL): string;

export interface GitStats {
    /** Commits reachable from HEAD. */
    total: number;
    /** How many of them an agent authored. */
    agent: number;
    /** The agent share as a whole percentage. */
    share: number;
    /** First commit date, YYYY-MM-DD. */
    since: string;
}

/** Commit counts from git at build time, or null when the clone is shallow or git is unavailable. */
export function gitStats(): GitStats | null;

export interface ScorecardCheck {
    name: string;
    /** 0-10, or -1 where the check did not apply. */
    score: number;
}

export interface Scorecard {
    /** Overall score, 0-10, one decimal. */
    score: number;
    checks: ScorecardCheck[];
    /** The date the published scan ran, YYYY-MM-DD. */
    date: string;
    /** The public report card behind the number. */
    url: string;
}

/** The published OpenSSF Scorecard for this repository, or null when the API cannot be read at build time. */
export function scorecard(): Promise<Scorecard | null>;

export interface LatestRelease {
    /** The release version, without the tag's `v` prefix. */
    version: string;
    /** The day it was published, YYYY-MM-DD. */
    date: string;
    /** The release page, where its notes are. */
    notes: string;
}

/** The newest published release, or null when the API cannot be read at build time. */
export function latestRelease(): Promise<LatestRelease | null>;

/** The repository's stargazer count, or null when the API cannot be read at build time. */
export function githubStars(): Promise<number | null>;

/** Downloads in the last month for each named npm package, keyed by name. */
export function npmDownloads(names: readonly string[]): Promise<Record<string, number | null>>;

export interface SearchBlock {
    /** Section heading, or "" for the prose above the first one. */
    heading: string;
    /** The id the renderer gave that heading, or "" when there is none to link to. */
    anchor: string;
    text: string;
}

export interface SearchEntry {
    url: string;
    title: string;
    /** Shelf label, so a result can say which part of the docs it is from. */
    section: string;
    blurb: string;
    blocks: SearchBlock[];
}

export interface DocsSearchPage {
    url: string;
    title: string;
    section: string;
    blurb: string;
}

/** Split one rendered documentation page into heading-led blocks. */
export function blocksFromPage(html: string): SearchBlock[];

/** Assemble the search index from pages and a source of each page's rendered HTML. */
export function docsSearchIndex(pages: DocsSearchPage[], htmlFor: (page: DocsSearchPage) => string | undefined): SearchEntry[];

/** Write dist/search.json from the documentation pages that were just built. */
export function docsSearch(options: { pages: DocsSearchPage[] }): AstroIntegration;

export interface PackPagesOptions {
    /** Folders under the build whose pages are left alone. */
    skip?: readonly string[];
}

/** Writes `index.html.br` beside every built page, for the Worker to send as it is. Goes last, after every integration that edits pages. */
export function packPages(options?: PackPagesOptions): AstroIntegration;

/** What `packPages` runs over the build: packs every page under a folder and says how many. */
export function packFolder(root: string, options?: PackPagesOptions): Promise<number>;
