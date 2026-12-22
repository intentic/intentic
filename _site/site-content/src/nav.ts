import { BENCHMARKS_PATH } from "./benchmarks";
import { comparePages, compareHref } from "./compare";
import { docsHref } from "./docs";
import { guidePages, guidesHref } from "./guides";
import { addOns, CLOUD_PATH, runOptions, SERVER_PATH, WHERE_IT_RUNS_PATH } from "./product";
import { DEMO_PATH } from "./site";

// Site navigation as data: one source for the bar, phone overlay and footer menus. The bar holds Product, Resources,
// Docs, Pricing and About: the two that open first, then the plain links, so the bar never alternates between them. A
// menu earns its panel when a reader picks between things the bar cannot name. Product is what a reader can get: the four machines a sandbox runs on (Download is one of them, not a
// tab), then what can be added to a running one. Docs is a plain link (2026-12-21): its home is the docs' map and every
// docs page carries the shelves in its sidebar, so a panel of the same seven shelves was a third copy of one list.
// Resources keeps the four kinds of reading; the footer, which is the site map, lists the rest. Building on intentic is a
// Docs shelf, not a tab of its own: on a site read almost only by developers, a "Developers" tab separated nobody.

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
}

export interface MenuSection {
    /** Absent for a single-shelf menu, where the rows are the grouping and a header would just repeat the trigger. */
    label?: string;
    items: MenuItem[];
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
    | {
          type: "link";
          label: string;
          href: string;
          /** The page's answer in a word, set beside its label for a reader who never opens it. */
          note?: string;
          /** Every path prefix this label is current for: Docs spans /docs and the API reference under /api. */
          prefixes: string[];
          external?: boolean;
      };

export const navEntries: NavEntry[] = [
    {
        // Two questions a reader brings before signing in: which machine the sandbox runs on, and what else it can have.
        // Singular on purpose: a "Products" menu would promise a suite, and the four machines are one workspace run four
        // ways. The demo is the workspace itself, so it is the panel's one action.
        type: "menu",
        label: "Product",
        prefixes: [WHERE_IT_RUNS_PATH, CLOUD_PATH, SERVER_PATH, "/download", "/os", "/phone", "/watch", "/extensions"],
        sections: [
            {
                label: "Run it on",
                // Only the four machines: the page that compares them is linked from the footer, not from here.
                items: runOptions.map((option) => ({ label: option.label, href: option.href, description: option.blurb, icon: option.icon })),
            },
            {
                label: "Add to it",
                items: addOns.map((addOn) => ({ label: addOn.label, href: addOn.href, description: addOn.blurb, icon: addOn.icon })),
            },
        ],
        action: { label: "Try the demo workspace", href: DEMO_PATH },
    },
    // Resources: four rows, in the order they are read, each line short enough to stay on one line in the panel. Guides and the blog are one row and one hub (/guides/); Community
    // is the Discord mark beside the bar, and the facts page sits in the footer.
    {
        type: "menu",
        label: "Resources",
        prefixes: ["/guides", "/blog", "/compare", "/benchmarks", "/changelog"],
        sections: [
            {
                items: [
                    // One row for everything written to be read: the guides hub lists the blog's posts under the guides.
                    {
                        label: "Guides & blog",
                        href: guidesHref(""),
                        description: "Answers about coding agents",
                        icon: "guides",
                        covers: [guidesHref(""), ...guidePages.map((page) => guidesHref(page.slug)), "/blog/"],
                    },
                    {
                        label: "Comparisons",
                        href: compareHref(""),
                        description: "Against Cursor, Claude Code",
                        icon: "compare",
                        covers: [compareHref(""), ...comparePages.map((page) => compareHref(page.slug))],
                    },
                    // Beside the comparisons, which argue in words what this measures in tokens and dollars.
                    {
                        label: "Benchmarks",
                        href: BENCHMARKS_PATH,
                        description: "Tokens and cost, measured",
                        icon: "benchmarks",
                    },
                    {
                        label: "Changelog",
                        href: "/changelog/",
                        description: "What shipped, in plain words",
                        icon: "changelog",
                    },
                ],
            },
        ],
    },
    {
        type: "link",
        label: "Docs",
        href: docsHref(""),
        prefixes: ["/docs", "/api"],
    },
    // Highest-intent click on a dev-tool site; a visitor who finds no pricing link assumes it's hidden. The note is there
    // because the word alone says "paid product" to everyone who does not click it.
    {
        type: "link",
        label: "Pricing",
        note: "Free",
        href: "/pricing/",
        prefixes: ["/pricing"],
    },
    // In the bar, not just the footer: trust matters before running a container with real credentials.
    {
        type: "link",
        label: "About",
        href: "/about/",
        prefixes: ["/about"],
    },
];
