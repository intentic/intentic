import { aboutMeta } from "./about";
import { BENCHMARKS_PATH, benchmarksMeta } from "./benchmarks";
import { compareHref, compareIndex, comparePages } from "./compare";
import { docsHref, docsPages } from "./docs";
import { FACTS_PATH, factsMeta } from "./facts";
import { guidePages, guidesHref, guidesIndex } from "./guides";
import { landingContent } from "./landing";
import { referenceHref, referencePages } from "./reference";

export interface PageMeta {
    title: string;
    description: string;
    /** Authored, not derived: the day the page went up. dateModified comes from git at build time. */
    datePublished: string;
}

// Every indexable route, keyed by canonical path; head, OpenGraph and JSON-LD all read from here.
export const pageMeta: Record<string, PageMeta> = {
    "/": { ...landingContent.meta, datePublished: "2026-07-06" },
    "/privacy/": {
        title: "Privacy Policy · intentic",
        description: "What personal data the intentic platform processes, why, who it is shared with, and your rights under the GDPR.",
        datePublished: "2026-07-03",
    },
    "/terms/": {
        title: "Terms of Service · intentic",
        description: "The terms governing use of the intentic platform: accounts, sandboxes we host, the hosted plan, acceptable use and liability.",
        datePublished: "2026-07-03",
    },
    "/acceptable-use/": {
        title: "Acceptable Use Policy · intentic",
        description: "What you may and may not do with the intentic platform and a sandbox we host for you, and how we enforce it.",
        datePublished: "2026-08-13",
    },
    "/dpa/": {
        title: "Data Processing Agreement · intentic",
        description: "The GDPR Article 28 agreement covering personal data we process on your behalf in a sandbox we host.",
        datePublished: "2026-08-13",
    },
    "/subprocessors/": {
        title: "Sub-processors · intentic",
        description: "Every provider we use to run the intentic platform, what each one does, where it processes data and under what safeguard.",
        datePublished: "2026-08-13",
    },
    "/delete-account/": {
        title: "Delete your account · intentic",
        description: "How to delete your intentic account and its data, in the Android app or in a browser, and what is kept afterwards.",
        datePublished: "2026-12-23",
    },
    // Every sitemap route needs an entry here, or it falls back to BaseLayout's generic brand line.
    "/about/": aboutMeta,
    // The dated fact sheet answer engines check with a `site:` search; its rows live in facts.ts.
    [FACTS_PATH]: factsMeta,
    // Every figure on it is computed at build from the bench's receipts; its words live in benchmarks.ts.
    [BENCHMARKS_PATH]: benchmarksMeta,
    // Only the blog index is here; a post's title/description live in its own frontmatter instead.
    "/blog/": {
        title: "The intentic blog",
        description:
            "What we have worked out about running a fleet of coding agents, and what we got wrong on the way. Releases are on the changelog.",
        datePublished: "2026-09-04",
    },
    // Answers the quickstart's objection; description leads with what the app removes, not what it's built with.
    "/phone/": {
        title: "intentic for Android: let your agent work on your phone",
        description:
            "Connect your own Android phone to your intentic sandbox. The agent sees the screen and works in the apps and folders you allow, and you can pause it from Quick Settings.",
        datePublished: "2026-10-05",
    },
    // The watch's own page: a watch has no browser, so it leads with how the app gets onto one.
    "/watch/": {
        title: "Intentic Device on Wear OS: let your agent work on your watch",
        description:
            "Connect your own Wear OS watch to your intentic sandbox. The agent sees the screen and works in the apps you allow, and you can pause it from a tile beside the watch face.",
        datePublished: "2026-10-17",
    },
    "/download/": {
        title: "Download Intentic for Windows and Linux",
        description:
            "Run an intentic sandbox on your computer without using a terminal. The desktop app installs Docker if needed, starts the sandbox and handles updates.",
        datePublished: "2026-08-02",
    },
    // Names the four answers, not the question: the doubt forms before sign-in, past where setup can reach.
    "/where-it-runs/": {
        title: "Where your intentic workspace runs: cloud, desktop, server or Intentic OS",
        description:
            "Run your AI agents in our cloud, on your own computer, on a server you own or on a spare PC with Intentic OS. What each costs and asks of you.",
        datePublished: "2026-08-29",
    },
    // The machine a reader has none of: what it does with the laptop shut, and what it costs, since both are searched for.
    "/cloud/": {
        title: "Cloud sandbox for coding agents · intentic",
        description: "A cloud machine for Claude Code, Codex and other agents. It keeps working with your laptop shut. Free every month, no card.",
        datePublished: "2026-12-22",
    },
    // For the reader about to pipe a script into a server: the command, and that everything it leaves is listed.
    "/server/": {
        title: "Run coding agents on your own server",
        description: "One command on a VPS, home server or old workstation. No open ports, free with no hour limit, and one command removes it.",
        datePublished: "2026-12-22",
    },
    // The dedicated OS page. Claims match _hosts/README.md and os-image/README.md: what holds by default, not at best.
    "/os/": {
        title: "Intentic OS · A spare PC as a machine for your AI agents",
        description:
            "Intentic OS turns a spare x86-64 PC into a dedicated machine for intentic sandboxes: an immutable Fedora bootc system with Docker, encrypted disk and updates that roll back.",
        datePublished: "2026-11-21",
    },
    // Entries come from GitHub Releases at build; description says what changed, not version numbers.
    "/changelog/": {
        title: "Changelog · intentic",
        description:
            "What's new in intentic: every release that changed something you'd notice, in plain language, newest first. Published straight from the release.",
        datePublished: "2026-08-10",
    },
    // The gallery's rows come from the registry repo at build time; only its framing is authored here.
    "/extensions/": {
        title: "Extensions · intentic",
        description:
            "Browse published intentic extensions. Each listing shows what it adds, who wrote it and the exact source commit you would install.",
        datePublished: "2026-08-01",
    },
    // The title answers "intentic pricing" directly, in the result itself.
    "/pricing/": {
        title: "Pricing · intentic is free. Bring your own AI plan",
        description:
            "intentic is free and MIT: every sandbox, capability and shared workspace, no tiers and no card. Agents run on AI plans you already pay for. A hosted sandbox is the one thing sold.",
        datePublished: "2026-09-06",
    },
    [compareHref("")]: compareIndex.meta,
    [guidesHref("")]: guidesIndex.meta,
    ...Object.fromEntries(docsPages.map((page) => [docsHref(page.id), page.meta])),
    // Entries come from the tree like the other books, so its <head> is as real as an authored page's.
    ...Object.fromEntries(referencePages.map((page) => [referenceHref(page.id), page.meta])),
    ...Object.fromEntries(comparePages.map((page) => [compareHref(page.slug), page.meta])),
    ...Object.fromEntries(guidePages.map((page) => [guidesHref(page.slug), page.meta])),
};

function normalize(path: string): string {
    return path.endsWith("/") ? path : `${path}/`;
}

export function getPageMeta(path: string): PageMeta | undefined {
    return pageMeta[normalize(path)];
}
