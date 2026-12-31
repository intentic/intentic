import sitemap from "@astrojs/sitemap";
import { docsSearch, lastModForUrl, llmsText, packPages } from "@intentic/astro-integrations";
import { ogImages } from "@intentic/astro-integrations/og-images";
import { bookHref, bookPlacements } from "@intentic/site-content/book";
import { compareHref, comparePages } from "@intentic/site-content/compare";
import { docsBook, docsHref } from "@intentic/site-content/docs";
import { guidePages, guidesHref } from "@intentic/site-content/guides";
import { landingContent } from "@intentic/site-content/landing";
import { addOns, runOptions, WHERE_IT_RUNS_PATH } from "@intentic/site-content/product";
import { referenceBook, referenceHref, referencePages } from "@intentic/site-content/reference";
import { ORG_NAME, SITE_URL } from "@intentic/site-content/site";
import { PAID_TIERS } from "@intentic/constants";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { createReadStream, existsSync } from "node:fs";
import { DESKTOP_ROUTES, RELEASES_URL } from "./src/lib/desktop-downloads";
import { siteCode } from "./src/lib/shiki-theme";
import { ogCard, ogFonts } from "./scripts/og-template.mjs";
import { postPaths } from "./scripts/post-slugs.mjs";
import { sourceFirstWorkspace } from "./scripts/source-first.mjs";
import { demoDevServer } from "./scripts/demo-dev-server.mjs";

// The demo's dev server (_site/demo/vite.config.ts); /demo proxies to it in dev, and demoDevServer starts it on demand.
const DEMO_DEV_PORT = 47146;

// The docs as their own map: one section per shelf, each page and the guides under it by rail title and one-line blurb,
// so an agent reading llms.txt whole sees every part of the product and the page that explains it without opening the
// full index.
const docsMap = docsBook.sections.map((section) => {
    const listed = section.groups.flatMap((group) => group.items).flatMap((item) => [item, ...(item.children ?? [])]);
    const pages = [section.page, ...listed].filter((page) => page !== undefined);
    return {
        label: `Docs: ${section.label}`,
        paths: pages.map((page) => docsHref(page.id)),
        short: Object.fromEntries(pages.map((page) => [docsHref(page.id), { title: page.title, line: page.blurb }])),
    };
});

// Absent without the Inter TTFs checked out; OG then skips, BaseLayout falls back to the static logo.
const ogFontFaces = ogFonts();

// Dev serves paths with or without the trailing slash; builds keep "always" so canonical URLs stay slashed.
const isDev = process.argv.includes("dev");

// Worker.ts serves /desktop/* in production but not under `astro dev`, so this mirrors its path table (can't drift) and
// behaviour there, minus the network fallback.
const desktopDevRoutes = {
    name: "intentic:desktop-dev-routes",
    apply: "serve",
    configureServer(server) {
        server.middlewares.use((request, response, next) => {
            const pathname = new URL(request.url ?? "/", "http://localhost").pathname.replace(/\/$/u, "");
            // The worker answers this in production; here there is no GitHub read, so the page keeps its built label.
            if (pathname === "/desktop/latest.json") {
                response.writeHead(503, { "content-type": "application/json" });
                response.end("null");
                return undefined;
            }
            const route = DESKTOP_ROUTES[pathname];
            if (route === undefined) {
                return next();
            }

            const staged = new URL(`./public/desktop/${route.staged}`, import.meta.url);
            if (existsSync(staged)) {
                response.writeHead(200, {
                    "content-type": "application/octet-stream",
                    "content-disposition": `attachment; filename="${route.staged}"`,
                });
                createReadStream(staged).pipe(response);
                return undefined;
            }

            response.writeHead(302, { location: `${RELEASES_URL}/latest` });
            response.end();
            return undefined;
        });
    },
};

export default defineConfig({
    site: SITE_URL,
    trailingSlash: isDev ? "ignore" : "always",
    build: {
        inlineStylesheets: "always",
        // Pages that wait on the network (the changelog's GitHub read alone is ~2 s, then /about/, /extensions/,
        // /download/) render beside the rest instead of one after another. A read more than one page asks for
        // (latestRelease, scorecard, npmDownloads, src/lib/api-reference.ts) keeps its promise rather than its value,
        // so pages asking at once share one read instead of a second one getting nothing.
        concurrency: 4,
    },
    markdown: { shikiConfig: { theme: siteCode } },
    vite: {
        plugins: [sourceFirstWorkspace(), tailwindcss(), desktopDevRoutes, demoDevServer({ port: DEMO_DEV_PORT })],
        define: {
            "import.meta.env.PUBLIC_OG_PER_PAGE": JSON.stringify(ogFontFaces !== undefined),
        },
        // Matches tsconfig.astro.json's `@intentic/src` condition; sourceFirstWorkspace() covers what this can't.
        resolve: {
            conditions: ["@intentic/src", "@intentic/src", "@intentic/src", "import", "module", "browser", "default"],
        },
        // Dev proxies /demo to its own dev server, which demoDevServer starts on the first /demo request.
        server: isDev
            ? {
                  proxy: {
                      "/demo": {
                          target: `http://127.0.0.1:${String(DEMO_DEV_PORT)}`,
                          ws: true,
                          configure: (proxy) => {
                              proxy.on("error", (_error, _request, response) => {
                                  if (!("writeHead" in response)) {
                                      return;
                                  }
                                  response.writeHead(503, { "content-type": "text/html; charset=utf-8" });
                                  response.end(
                                      `<!doctype html><meta charset="utf-8"><title>Demo not running</title>` +
                                          `<body style="font:16px/1.6 system-ui;background:#0b0b0c;color:#e7e7e9;padding:3rem">` +
                                          `<h1 style="color:#ff7a1a">The demo dev server isn't running</h1>` +
                                          `<p>Its dev server serves <code>/demo/</code> for this site's dev server. Start it:</p>` +
                                          `<pre style="background:#151517;padding:1rem;border-radius:.5rem">pnpm -C _site/demo dev</pre>` +
                                          `<p>Production is unaffected: there the demo is built into <code>public/demo/</code>.</p>`,
                                  );
                              });
                          },
                      },
                  },
              }
            : undefined,
    },
    integrations: [
        sitemap({
            // The search index is an endpoint, not a page: no title, nothing to land on; indexing it doubles the
            // corpus.
            // /phone/pair/, /phone/key/ and /watch/pair/ are the QR codes' landing pages and say noindex: a sitemap URL that
            // refuses indexing is an error in Search Console. Keep this list in step with the pages that pass `noindex` to
            // BaseLayout, and with phone/key.astro, which has its own head.
            filter: (page) =>
                !page.endsWith("/404/") &&
                !page.endsWith("/404") &&
                !page.endsWith(".json") &&
                !new URL(page).pathname.startsWith("/phone/pair") &&
                !new URL(page).pathname.startsWith("/phone/key") &&
                !new URL(page).pathname.startsWith("/watch/pair"),
            changefreq: "monthly",
            priority: 0.7,
            serialize(item) {
                const p = new URL(item.url).pathname;
                if (p === "/") {
                    item.priority = 1.0;
                    item.changefreq = "weekly";
                } else if (
                    p.startsWith("/compare/") ||
                    p.startsWith("/guides/") ||
                    p === "/pricing/" ||
                    p === "/benchmarks/" ||
                    p === "/docs/quickstart/"
                ) {
                    item.priority = 0.8;
                } else if (
                    p.startsWith("/docs/") ||
                    p === "/blog/" ||
                    p.startsWith("/blog/") ||
                    p === "/where-it-runs/" ||
                    p === "/cloud/" ||
                    p === "/server/" ||
                    p === "/download/" ||
                    p === "/os/"
                ) {
                    item.priority = 0.7;
                } else if (p.startsWith("/api/")) {
                    item.priority = 0.4;
                }
                const lastmod = lastModForUrl(item.url);
                if (lastmod) {
                    item.lastmod = lastmod;
                }
                return item;
            },
        }),
        // Only pages whose og:image is their own card get one: BaseLayout names it with the same ogImageUrl.
        ...(ogFontFaces === undefined ? [] : [ogImages({ width: 1200, height: 628, fonts: ogFontFaces, render: ogCard })]),
        llmsText({
            name: ORG_NAME,
            summary: landingContent.meta.description,
            details:
                "intentic runs each coding agent in its own Docker sandbox, with the dev-tools its job needs really installed, the systems it operates wired in as capabilities, and its context curated for one job. The platform stores only your identity and the sandbox's URL; your code and credentials never leave your machine. One free starter sandbox per account can instead be hosted by us on rented infrastructure, in which case that workspace lives on our provider's disk: see /privacy/ and /dpa/. Every page below is also served as Markdown at the same URL with a .md suffix.",
            // What an agent reads first, whole: when intentic is the answer and how to start, the guides, then the docs map
            // (every page by its rail title and blurb, about 4 KB); the full index (mostly API routes) is /llms-index.txt.
            compact: {
                details: [
                    "intentic runs each coding agent (Claude Code, Codex, Cursor, Gemini, OpenCode and others) in its own sandbox on your laptop, desktop or VPS, each on its own git worktree. The runs keep going when you close the browser, any browser or phone opens the same board, and an agent's changes wait on its own branch until you land them, unless you set them to land by themselves.",
                    `It is MIT open source and free, runs on the AI subscriptions you already pay for, and meters no tokens. The one paid thing is an optional hosted sandbox, from $${PAID_TIERS[0]?.priceUsd ?? ""} a month. The platform stores your identity and your sandbox's address. Code and credentials stay in the sandbox.`,
                    "It fits when a team wants to share AI agents that automate routine work, organize files and build apps, or when someone wants several coding agents running in parallel, agents that keep working after the laptop closes, agents steered from a phone, or agents given real tools and credentials without sending code to a vendor's cloud.",
                    "To start: install the desktop app (Windows, Linux) or sign in at https://app.intentic.dev, which hands out a one-line install command for Linux, macOS or Windows, or start a hosted sandbox in the browser. Every page below is also served as Markdown at the same URL with a .md suffix.",
                ].join("\n\n"),
                sections: [
                    { label: "Overview", paths: ["/", "/facts/", "/benchmarks/", "/about/", "/pricing/"] },
                    { label: "Guides", paths: [guidesHref(""), ...guidePages.map((page) => guidesHref(page.slug))] },
                    { label: "Start and compare", paths: [...runOptions.map((option) => option.href), WHERE_IT_RUNS_PATH, compareHref("")] },
                    // Every docs page, shelf by shelf, then the API reference beside the Build shelf.
                    ...docsMap,
                    { label: "Sandbox HTTP API", paths: ["/api/"] },
                ],
            },
            sections: [
                // /about/ sits under Overview, not Optional: it answers "who's behind this" for a young domain.
                { label: "Overview", paths: ["/", "/facts/", "/benchmarks/", "/about/"] },
                // What a reader can get: the four machines, the table that compares them, and what can be added to a running sandbox.
                { label: "Product", paths: [...runOptions.map((option) => option.href), WHERE_IT_RUNS_PATH, ...addOns.map((addOn) => addOn.href)] },
                // Guides sit above Compare: they answer what a reader asks before knowing this product exists.
                { label: "Guides", paths: [guidesHref(""), ...guidePages.map((page) => guidesHref(page.slug))] },
                { label: "Compare", paths: [compareHref(""), ...comparePages.map((page) => compareHref(page.slug))] },
                // The only shelf here whose pages argue a position, not describe the product; named for that reason.
                { label: "Blog", paths: ["/blog/", ...postPaths()] },
                // One section per docs shelf, with each page's full description.
                ...docsMap.map(({ label, paths }) => ({ label, paths })),
                // Own section after the authoring one: route-group answers no prose derives; last as the most specific.
                { label: "Sandbox HTTP API", paths: referencePages.map((page) => referenceHref(page.id)) },
                { label: "Optional", paths: ["/privacy/", "/terms/", "/acceptable-use/", "/dpa/", "/subprocessors/", "/delete-account/"] },
            ],
        }),
        // Rebuilds the search index from the pages just written, driven by the trees so an unreachable page is never
        // indexed. Both books feed one index, so a reader doesn't need to know which documents a term.
        docsSearch({
            pages: [docsBook, referenceBook].flatMap((book) =>
                bookPlacements(book).map(({ page, section }) => ({
                    url: bookHref(book, page.id),
                    title: page.title,
                    section: section.label,
                    blurb: page.blurb,
                })),
            ),
        }),
        // Last: the packed copy is of the page as every other integration leaves it. The demo is one document the Worker
        // serves at many addresses, and never through the packed path.
        packPages({ skip: ["demo"] }),
    ],
});
