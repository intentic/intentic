import { productHref } from "./product";
import { githubProfileUrl, githubUrl, linkedinProfileUrl, personalSiteUrl } from "./site";

// Who builds this, as data, shared by the landing page's trust band and /about/. Every claim here must be checkable:
// linkable to a public profile, or measured from this repo at build time (`gitStats()`), never authored as a number. No
// testimonials, logo walls, or vague claims.

/** Link to a profile a reader can check; `logo` keys into AboutLinks.astro's glyph map. */
export interface AboutLink {
    label: string;
    href: string;
    logo: "github" | "linkedin" | "globe";
}

/** A hover card's words, held by the site's kit to its budgets (site/DESIGN.md, "Detail on demand"). */
export interface KitTip {
    title: string;
    body: string;
    rows?: { label: string; value: string }[];
    link?: { label: string; href: string };
}

/** One checkable claim, in the only words the site has for it. The home page's trust band lists `title`, `line` and
 *  the evidence link; /about/ sets the same claim as a tile with `tip` behind it. `glyph` names the subject in the
 *  site's glyph registry (site/src/lib/navIcons.ts), the mark its nav menu entry carries. */
export interface TrustClaim {
    glyph: "self-hosting" | "code" | "branch";
    /** Four words at most. */
    title: string;
    /** The claim, twelve words at most. */
    line: string;
    /** What the line left out. */
    tip: KitTip;
    /** Where a reader checks it: an action of four words at most. */
    evidence: { label: string; href: string };
    /** The build-time number that proves it, if any; measured, never authored. */
    stat?: "commits";
}

/** A line of the background list: the lead is bolded, the rest is context. */
export interface BackgroundItem {
    lead: string;
    body: string;
    /** What the timeline prints in the margin beside it: a span, a year, or a discipline. */
    marker: string;
}

/** An open-source library that shipped and got used, independently of intentic. */
export interface OpenSourceProject {
    name: string;
    body: string;
    href: string;
}

export const CREATOR_NAME = "Artur Kurowski";
export const CREATOR_HANDLE = "radarsu";

// Split so no `\S+@\S+` exists in served HTML; assembled in the browser to dodge harvesters.
export const CONTACT_EMAIL_PARTS = { user: "radarsu", domain: "gmail.com" } as const;

export const creatorLinks: AboutLink[] = [
    { label: "GitHub", href: githubProfileUrl, logo: "github" },
    { label: "LinkedIn", href: linkedinProfileUrl, logo: "linkedin" },
    { label: "radarsu.com", href: personalSiteUrl, logo: "globe" },
];

export const creatorRole = "Full-stack engineer, DevOps, and 15+ years of shipping production systems.";

export const creatorBio = "Developer's job has changed: we're now AI operators.";

// Leads with the claim, not the name, since the band a reader just left already led with the name.
export const aboutHero = {
    eyebrow: "About the creator",
    headline: "Built in the open, by one engineer and his agents.",
    lede: "intentic has no investors, growth team or usage data to sell.",
    portraitAlt: `${CREATOR_NAME}, the creator of intentic`,
};

// The three claims a reader can check, each linked to where they check it. One version of each: the landing band and
// /about/ both read these, and neither keeps a longer or shorter copy of its own.
export const trustClaims: TrustClaim[] = [
    {
        glyph: "self-hosting",
        title: "Self-hosted",
        line: "The platform never holds your code or keys.",
        tip: { title: "What it holds", body: "Your identity, your sandbox's name and URL, billing state and teammates' grants." },
        evidence: { label: "See what it holds", href: `${productHref("connect")}#platform` },
    },
    {
        glyph: "code",
        title: "Open source first",
        line: "All of intentic is MIT on GitHub, with no hidden binaries.",
        tip: {
            title: "Optional analytics",
            body: "A sandbox you run sends us nothing. The app and desktop app have optional product analytics: a masked replay that leaves your workspace text out, and a switch under Settings, Data.",
            link: { label: "See what it records", href: "/privacy/" },
        },
        evidence: { label: "Read the source", href: githubUrl },
    },
    {
        glyph: "branch",
        title: "It builds itself",
        line: "Agents wrote most of intentic in public.",
        tip: { title: "Every commit logged", body: "Every commit they made sits in the public log, and this page counts them when it is built." },
        evidence: { label: "Read the commit log", href: `${githubUrl}/commits/main` },
        stat: "commits",
    },
];

/** What the claims cannot show yet. A trust section with no admission reads as marketing. */
export const trustAdmission = "It is new: there are no customer counts, testimonials or maturity claims yet.";

/** The label under the build-time commit count, wherever a claim prints it. */
export const commitsSince = (since: string): string => `commits since ${since}`;

/** /about/'s head over the claims; its lede is `trustAdmission`. */
export const trustHead = {
    eyebrow: "Why trust it",
    heading: "Three things you can check without asking me.",
};

// Ordered as a career runs, not as a ranked list; `marker` is the timeline's margin span.
export const background: BackgroundItem[] = [
    { marker: "Education", lead: "CS degree", body: "from the Polish-Japanese Academy of Information Technology (PJATK), Warsaw." },
    {
        marker: "Billon",
        lead: "Distributed ledger, in production",
        body: "the first company to receive an EU e-money licence using its own distributed ledger technology.",
    },
    { marker: "5 years", lead: "Ran a software house", body: "of around 15 people, shipping client systems end to end." },
    { marker: "Leadership", lead: "CTO and team lead", body: "shipped the systems, and led the people and habits around them." },
    { marker: "Specialties", lead: "Backend to bare metal", body: "TypeScript, NestJS, P2P protocols, CI/CD, and clean architecture." },
];

/** The heads of /about/'s later bands, in the kit's budgets (site/DESIGN.md, "Words"). */
export const aboutBands = {
    background: { eyebrow: "Background", heading: "Fifteen years before the first line of this." },
    why: "Why intentic exists",
    openSource: {
        eyebrow: "Before intentic",
        heading: "Libraries that shipped and got used on their own.",
        /** `installs` is npm's monthly total for all of them, rounded to thousands; absent when npm did not answer for every one. */
        lede: (installs?: string): string =>
            installs === undefined
                ? "People who have never heard of intentic still install them."
                : `Roughly ${installs} installs a month, counted by npm, not by me.`,
        perMonth: "downloads a month",
    },
    close: { heading: "Run it on your own machine.", action: "Download the app" },
};

export const openSource: OpenSourceProject[] = [
    {
        name: "ts-import",
        body: "Import TypeScript files into plain Node.js at runtime, with no compile step.",
        href: "https://github.com/radarsu/ts-import",
    },
    {
        name: "rpc-websocket-client",
        body: "A small, typed JSON-RPC 2.0 client over WebSockets with async/await.",
        href: "https://github.com/radarsu/rpc-websocket-client",
    },
    {
        name: "validate-polish",
        body: "Validators for Polish identifiers (PESEL, NIP, REGON) that actually pass the checksum tests.",
        href: "https://github.com/radarsu/validate-polish",
    },
    {
        name: "options-defaults",
        body: "Deep-merge options objects with their defaults, predictably.",
        href: "https://github.com/radarsu/options-defaults",
    },
];

/** /about/'s "Why intentic exists", in one sentence. */
export const whyIntentic = "intentic gives agents the tools, context and access to finish real work, under your control.";

/** The names intentic is confused with, as /about/ says it. The full statement, for search engines, is `ORG_DISAMBIGUATION`. */
export const notRelated = "intentic.dev is not related to Augment Code's Intent or to Intentic Technologies.";

export const aboutMeta = {
    title: `About · ${CREATOR_NAME}, the creator of intentic`,
    description:
        "Who builds intentic: Artur Kurowski, a full-stack engineer with 15+ years in production systems. Verifiable background and MIT source on GitHub.",
    datePublished: "2026-08-02",
};
