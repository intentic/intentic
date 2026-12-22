# site-content

The words, documentation trees and page metadata of intentic.dev as typed TypeScript data, kept apart from the Astro markup that lays them out.

```mermaid
flowchart LR
    content(["site-content"]) --> books["Books<br/>docs · api"]
    books --> rail["Sidebar, search,<br/>llms.txt sections"]
    content --> meta["page-meta.ts<br/>title, description, date"]
    meta --> head["head, OpenGraph,<br/>JSON-LD"]
    content --> pages["Page markup<br/>_site/site/src/pages"]
```

- Read only by `_site/site`, at build. Each module is exported as raw source by subpath (`@intentic/site-content/docs`), so there is no build step.
- A `Book` (`book.ts`) is one documentation tree with its own root, sidebar and search scope: `docs.ts` for every reader, shelved by the product's own parts as the editor names them (Get started, Agents, Connections, Automations, Guardrails & access, Sandboxes, Build on intentic), where every page opens with its "In short" facts, and `reference.ts` for the sandbox HTTP API, generated from `@intentic/sandbox-openapi` behind a few hand-written pages. A new docs page is an entry in its tree plus an `.astro` page under `_site/site/src/pages/`.
- `topics.ts` ties one product concept's two depths together: its one docs page and the API groups that do it. A docs page lists its API groups under its title, and an API group page links to its docs page. Every name is checked against the trees at build, and an API group has one home.
- `product.ts` is what a reader can get: the four machines a sandbox runs on (`runOptions`) and what can be added to a running one (`addOns`: the phone and watch apps, extensions). The Product menu, the footer and llms.txt read it. Each of the four has a page of its own (`/cloud/`, `/download/`, `/server/`, `/os/`), and `/where-it-runs/` only compares them. What the workspace does has no pages of its own: the home page's tour shows it and each row links the docs page that explains it.
- `page-meta.ts` maps every indexable path to its title, description and `datePublished`; `dateModified` comes from git at build.
- `compare.ts` holds comparison copy, competitor strengths, official sources and visible FAQ answers. Each page's `verifiedOn` records when its retained sources were read; it is not a publication date. The same FAQ data drives the visible answers and structured data. Search targets and their answer locations are recorded in [the comparison research map](../../docs/marketing/comparison-search-research.md).
- Prices, tiers, origins and legal specifics are imported from `@intentic/constants`, so the site cannot state a figure the product does not use.
- Every browser way in (`HOSTED_START_URL`: the landing page's "Start in your browser" and "Or start in your browser",
  the guides, the download page, `/cloud/`, Where it runs, and pricing's "Start a cloud sandbox") opens the app's `/start/hosted`
  entry, which keeps the cloud ask through sign-in, opens the visitor's own cloud sandbox when they have one, and
  otherwise offers to make one. Ordinary app links keep their normal workspace destination. Free hosting upgrades only
  when the reader chooses a paid machine.

## Key files

- [src/book.ts](src/book.ts) — the `Book` shape and the helpers every tree shares.
- [src/docs.ts](src/docs.ts) — the `/docs` tree: shelves, order, blurbs and page meta.
- [src/topics.ts](src/topics.ts) — each concept's docs page and API groups.
- [src/page-meta.ts](src/page-meta.ts) — title, description and publish date per path.
- [src/nav.ts](src/nav.ts) — the nav bar, phone menu and footer as data.
- [src/site.ts](src/site.ts) — site URL, app URL, demo path and organisation facts.
- [src/landing.ts](src/landing.ts) — the homepage copy.
- [src/machines/cloud.ts](src/machines/cloud.ts) — `/cloud/`: the day a cloud sandbox spends awake and asleep, its sizes' words and its questions. The day is a list of stretches; every time and total on the page is worked out from it.
- [src/machines/server.ts](src/machines/server.ts) — `/server/`: the setup command's transcript, what it leaves on a server and its questions, held to `ic`'s own words by `_site/site/src/lib/server-setup.test.ts`.
- [src/access-map.ts](src/access-map.ts) — the home page's "Who reaches what" band: its words and the sample sandbox it draws, held to the daemon's access rules by `_site/site/src/lib/access-map/access-lighting.test.ts`.

## Commands

```sh
pnpm --filter @intentic/site-content typecheck
```
