import { BENCHMARKS_PATH } from "./benchmarks";
import { comparePages, compareHref } from "./compare";
import { docsDestinations, docsHref } from "./docs";
import { guidePages, guidesHref } from "./guides";
import type { ShotImage } from "./landing";
import { productHref, productPages, runOptions, WHERE_IT_RUNS_PATH } from "./product";
import { referenceDestinations } from "./reference";
import { DEMO_PATH, discordUrl } from "./site";

// Site navigation as data: one source for the bar, phone overlay and footer menus. The bar holds Product, Docs,
// Resources, Pricing and About. Building on intentic is a Docs shelf, not a tab of its own: on a site read almost only by
// developers, a "Developers" tab separated nobody, and split each topic it held between two books. Compare is a Resources
// row, not a tab. Download is not a tab of its own: it is one of the four machines under Product, "Where it runs",
// beside the cloud, a server and Intentic OS, because those are the one decision a reader makes before signing in.

export interface MenuItem {
    label: string;
    href: string;
    /** One short line under the label: what the page answers. Omitted for a menu that shows labels alone. */
    description?: string;
    /** Icon key drawn to the left of the label, resolved by the site's `navIcons`. */
    icon?: string;
    /** Every page this row stands for, marked current from any of them, not just its href (book rows only). */
    covers?: string[];
    external?: boolean;
    /** Previewed in the panel's rail while this row is hovered. Product rows only. */
    shot?: ShotImage;
}

export interface MenuSection {
    /** Absent for a single-shelf menu, where the rows are the grouping and a header would just repeat the trigger. */
    label?: string;
    items: MenuItem[];
    /** "strip": a row of small tiles across the panel's foot, under the rows and their preview, rather than a column.
     *  For a short set of peers the reader picks between (Product's four machines). The phone sheet lists it as rows. */
    shape?: "strip";
}

export type NavEntry =
    | {
          type: "menu";
          label: string;
          /** Every path prefix this label is current for: Resources spans /guides, /blog, /compare, /changelog. */
          prefixes: string[];
          sections: MenuSection[];
          /** The one action at the foot of the panel. */
          action?: { label: string; href: string; external?: boolean };
      }
    | { type: "link"; label: string; href: string; prefix: string; external?: boolean };

// Feature pages as menu rows, one column; each row's label is its page's navLabel, not its slug.
// Every row carries a shot (even Automations' diagram), so the preview rail never falls back to the row above's picture.
const productItems = (): MenuItem[] =>
    productPages.map((page) => {
        // Falls back to the page hero when there's no menuShot; a hero fits a page column, not the rail's 16:10 box.
        const shot = page.menuShot ?? (page.hero && { name: page.hero.name, alt: page.hero.alt });
        return {
            label: page.navLabel,
            href: productHref(page.slug),
            description: page.menuBlurb,
            icon: page.icon,
            ...(shot ? { shot } : {}),
        };
    });

export const navEntries: NavEntry[] = [
    {
        // One product, two questions about it: what it does, and which machine it runs on. Singular on purpose: a
        // "Products" menu would promise a suite, and the four machines are one workspace run four ways.
        type: "menu",
        label: "Product",
        prefixes: ["/features", WHERE_IT_RUNS_PATH, "/download", "/os"],
        sections: [
            { label: "What it does", items: productItems() },
            {
                label: "Where it runs",
                shape: "strip",
                items: runOptions.map((option) => ({ label: option.label, href: option.href, description: option.blurb, icon: option.icon })),
            },
        ],
        action: { label: "Try the demo workspace", href: DEMO_PATH },
    },
    {
        type: "menu",
        label: "Docs",
        // The API reference is its own generated book, reached from the Build shelf, so Docs stays current there.
        prefixes: ["/docs", "/api"],
        // One row per shelf, in reading order: where a reader is, not how the system is built.
        sections: [
            {
                items: docsDestinations.map((destination) =>
                    // The Build shelf's row also stands for the API reference, which its Reference group links to.
                    destination.href === docsHref("build")
                        ? {
                              ...destination,
                              covers: [...destination.covers, ...referenceDestinations.flatMap((entry) => entry.covers ?? [entry.href])],
                          }
                        : destination,
                ),
            },
        ],
        // The most read page after the overview, and the one a new reader came for.
        action: { label: "Quickstart", href: docsHref("quickstart") },
    },
    // Resources, ordered as read: guides, blog/compare/benchmarks, the gallery, changelog, community. No `covers` on blog (markdown).
    {
        type: "menu",
        label: "Resources",
        prefixes: ["/guides", "/blog", "/compare", "/benchmarks", "/changelog", "/extensions"],
        sections: [
            {
                items: [
                    {
                        label: "Guides",
                        href: guidesHref(""),
                        description: "Questions people ask about coding agents",
                        icon: "guides",
                        covers: [guidesHref(""), ...guidePages.map((page) => guidesHref(page.slug))],
                    },
                    {
                        label: "Blog",
                        href: "/blog/",
                        description: "What we worked out, and got wrong",
                        icon: "blog",
                    },
                    {
                        label: "Comparisons",
                        href: compareHref(""),
                        description: "Cursor, Claude Code, Conductor, cloud agents",
                        icon: "compare",
                        covers: [compareHref(""), ...comparePages.map((page) => compareHref(page.slug))],
                    },
                    // Beside the comparisons, which argue in words what this measures in tokens and dollars.
                    {
                        label: "Benchmarks",
                        href: BENCHMARKS_PATH,
                        description: "Measured against Claude Code and 13 ADEs",
                        icon: "benchmarks",
                    },
                    // A catalog people browse, beside the other things published here; installing one is a Docs page.
                    {
                        label: "Extensions gallery",
                        href: "/extensions/",
                        description: "What people have published",
                        icon: "extensions",
                    },
                    {
                        label: "Changelog",
                        href: "/changelog/",
                        description: "What shipped, in plain words",
                        icon: "changelog",
                    },
                    {
                        label: "Community",
                        href: discordUrl,
                        description: "Ask in Discord",
                        icon: "community",
                        external: true,
                    },
                ],
            },
        ],
        // A page, not a file: the one-page answer to what intentic is, costs and runs on.
        action: { label: "intentic, in facts", href: "/facts/" },
    },
    // Highest-intent click on a dev-tool site; a visitor who finds no pricing link assumes it's hidden.
    {
        type: "link",
        label: "Pricing",
        href: "/pricing/",
        prefix: "/pricing",
    },
    // In the bar, not just the footer: trust matters before running a container with real credentials.
    {
        type: "link",
        label: "About",
        href: "/about/",
        prefix: "/about",
    },
];
