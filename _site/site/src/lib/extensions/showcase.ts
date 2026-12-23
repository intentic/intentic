// HOW THE /extensions/ GALLERY PRESENTS A LISTING. The registry says what installs; this says what a visitor reads: which
// listings stay out of the gallery, the name a person says rather than the registry id, a plain line for the listings
// the site has words for, and who published it. Each listing's mark is a file in src/assets/extensions/, named by
// its registry id (marks.ts reads them).

import type { RegistryEntry } from "@intentic/registry";
import { cardLine } from "./card-line";

/** Still installable from the app, not shown in the gallery: the reference build for authors, and the sandbox's debug log. */
export const HIDDEN: ReadonlySet<string> = new Set(["intentic.example", "intentic.logs"]);

/** Names an id cannot spell, for a listing that gives itself no `title`. */
const TITLES = {
    "intentic.e-urzad": "e-Urząd",
} as const satisfies Record<string, string>;

/** What each listing does, in a visitor's words; at most twelve. A listing without one gets its description cut by cardLine. */
export const LINES = {
    "intentic.acceptance": "User stories, checked by agents clicking through your running app",
    "intentic.contact-sheet": "See any folder of photos as a contact sheet",
    "intentic.deployments": "Container health, incidents and one-click redeploys through Komodo",
    "intentic.documentation": "Docs for every repository and package, written by AI, reviewed by people",
    "intentic.e-urzad": "Cases, e-deliveries and signature checks for Polish public offices",
    "intentic.everyday-viewers": "Open calendars, spreadsheets, GPS tracks, subtitles and fonts in the workspace",
    "intentic.feeds": "Start an automation when an RSS or Atom feed publishes",
    "intentic.homelab": "Connect Home Assistant, Paperless-ngx, Jellyfin and Immich to your agents",
    "intentic.issues": "An inbox for the bugs your users report",
    "intentic.knowledge": "Your notes as a typed graph you browse and agents query",
    "intentic.logs": "Terminal captures, run logs and the daemon log in one place",
    "intentic.maintenance": "Each repository's routine upkeep, decided from evidence and done by agents",
    "intentic.prawo": "Polish statutes and court rulings for your agent, with citations",
    "intentic.saldeo": "Match bank payments to open invoices in SaldeoSMART",
    "intentic.windows-apps": "Windows apps and games through Wine, Proton or a Windows VM",
    "intentic.workflows": "Design graphs of agent sessions, run them, and gate releases on them",
} as const satisfies Record<string, string>;

/** A table's entry for a registry id; a listing the site has no words for reads undefined. */
const entryOf = (table: Readonly<Record<string, string>>, name: string): string | undefined => (Object.hasOwn(table, name) ? table[name] : undefined);

export const isShown = (entry: RegistryEntry): boolean => !HIDDEN.has(entry.name);

/** What the listing calls itself, else its id after the publisher in words: "intentic.everyday-viewers" reads "Everyday viewers". */
export const galleryTitle = ({ name, title: given }: Pick<RegistryEntry, "name" | "title">): string => {
    const own = given ?? entryOf(TITLES, name);
    if (own !== undefined) {
        return own;
    }
    const words = (name.split(".").at(-1) ?? name).split(/[-_]+/u).filter((word) => word !== "");
    const title = words.join(" ");
    return title.charAt(0).toUpperCase() + title.slice(1);
};

export const galleryLine = (entry: RegistryEntry): string | undefined =>
    entryOf(LINES, entry.name) ?? (entry.description === undefined ? undefined : cardLine(entry.description, entry.name));

/** Who published it: the account that owns the source repository ("intentic", "radarsu"), else the source's host. */
export const publisherOf = (entry: RegistryEntry): string | undefined => {
    const url = entry.install?.url;
    if (url === undefined) {
        return undefined;
    }
    const owner = /^(?:https?:\/\/|git@)(?:www\.)?(?:github\.com|gitlab\.com|codeberg\.org)[/:]([^/]+)\//iu.exec(url)?.[1];
    if (owner !== undefined) {
        return owner;
    }
    return URL.canParse(url) ? new URL(url).host : undefined;
};

/** The scan's verdict on the listed commit, as a visitor reads it; undefined while it loads or before the first scan. */
export const loadProblem = (entry: RegistryEntry): string | undefined => {
    if (entry.checks === undefined) {
        return undefined;
    }
    const broken = entry.checks.manifest !== "ok" || (entry.checks.bundle !== "ok" && entry.checks.bundle !== "none");
    return broken ? "Doesn't load at the listed version" : undefined;
};
