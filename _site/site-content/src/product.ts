import { FREE_TIER, PAID_TIERS } from "@intentic/constants";
import { hosted } from "./hosted";
import type { ShotImage } from "./landing";
import { APP_URL, HOSTED_START_URL } from "./site";

// THE PRODUCT, as the things a reader can get: the four machines a sandbox runs on, and what can be added to one (a
// device it may use, an extension). What the workspace does is not a product of its own: it is one surface, shown on
// the home page and explained in the docs. The four feature pages that used to stand here (2026-08 to 2026-12) split
// that one surface into four pseudo-products and repeated the docs; their addresses redirect to the docs pages
// (worker.ts).

/** How a shot is framed on the page: a browser window, a phone, or the bare image. */
export type ShotFrame = "browser" | "phone" | "bare";

export interface ProductShot extends ShotImage {
    frame: ShotFrame;
}

// THE FOUR MACHINES a workspace can run on, as data: one source for the Product menu's strip, the footer and the
// /where-it-runs/ hub, so a name or a price cannot say one thing in the bar and another on the page. Each option
// answers the same questions, which is what lets the hub set them as one table: the questions once, as its column
// heads, and a short value in each cell (five words or so). The detail is on the option's own page, and each has one
// (2026-12-22): until then the cloud and the server linked to their rows of the table, which answered nothing more.

export const WHERE_IT_RUNS_PATH = "/where-it-runs/";
export const CLOUD_PATH = "/cloud/";
export const SERVER_PATH = "/server/";

/** The setup screen opened on "a machine of mine": it hands out the one-line command with a setup code in it. */
export const MINE_SETUP_URL = `${APP_URL}/setup?machine=mine`;

export type RunOptionId = "cloud" | "desktop" | "server" | "os";

export interface RunOption {
    id: RunOptionId;
    /** Its name in the menu, the footer and the hub's column head. */
    label: string;
    /** The menu tile's second line: a few words, the one thing that sets it apart. */
    blurb: string;
    /** Glyph key (site/src/lib/navIcons.ts). */
    icon: string;
    /** Where the menu sends a reader to read about it. */
    href: string;
    /** The hub's answers, one per column of its table. */
    whose: string;
    price: string;
    /** The ceiling on awake hours, or "None". */
    hours: string;
    asks: string;
    /** Whether it keeps working with the reader's laptop shut, and the condition where there is one. */
    away: { works: boolean; note?: string };
    start: { label: string; href: string };
}

export const runOptions: readonly RunOption[] = [
    {
        id: "cloud",
        label: "Cloud sandbox",
        blurb: "No install",
        icon: "cloud",
        href: CLOUD_PATH,
        whose: "Ours",
        price: `Free, or from $${PAID_TIERS[0]?.priceUsd}`,
        hours: `${FREE_TIER.monthlyHours} a month free`,
        asks: "A sign-in, no card",
        away: { works: true, note: `Sleeps after ${hosted.idleStopMinutes} idle minutes` },
        start: { label: "Start a cloud sandbox", href: HOSTED_START_URL },
    },
    {
        id: "desktop",
        label: "Desktop app",
        blurb: "Windows, Linux",
        icon: "desktop",
        href: "/download/",
        whose: "Your computer",
        price: "Free",
        hours: "None",
        asks: "An installer; on a Mac, a command",
        away: { works: false, note: "Only while it is awake" },
        start: { label: "Download the app", href: "/download/" },
    },
    {
        id: "server",
        label: "Your server",
        blurb: "One command",
        icon: "server",
        href: SERVER_PATH,
        whose: "A server you own or rent",
        price: "Free",
        hours: "None",
        asks: "One pasted command",
        away: { works: true },
        start: { label: "Get the command", href: MINE_SETUP_URL },
    },
    {
        id: "os",
        label: "Intentic OS",
        blurb: "A PC of its own",
        icon: "os",
        href: "/os/",
        whose: "A PC you give it",
        price: "Free",
        hours: "None",
        asks: "A PC you can erase",
        away: { works: true },
        start: { label: "See Intentic OS", href: "/os/" },
    },
];

/** Something added to a sandbox once it runs: a device of yours its agent may use, or an extension. */
export interface AddOn {
    label: string;
    /** The menu row's second line: what it gives the agent or the reader. */
    blurb: string;
    /** Glyph key (site/src/lib/navIcons.ts). */
    icon: string;
    href: string;
}

export const addOns: readonly AddOn[] = [
    { label: "Your phone", blurb: "Android: the agent uses apps you allow", icon: "phone", href: "/phone/" },
    { label: "Your watch", blurb: "Wear OS, the same app", icon: "watch", href: "/watch/" },
    { label: "Extensions", blurb: "Views, connectors and skills to install", icon: "extensions", href: "/extensions/" },
];
