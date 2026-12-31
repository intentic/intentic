# site

The Astro site behind intentic.dev: static pages served by a Cloudflare Worker.

The words come from [site-content](../site-content), the build integrations from [astro-integrations](../astro-integrations), and `/demo/` from [demo](../demo). `/api` is generated from `@intentic/sandbox-openapi`. The Worker adds redirects, install scripts, downloads and a live notice, and sends each page as the build compressed it while no notice is up.

## Rules

- One line of [src/styles/look.css](src/styles/look.css) says which look the site wears, and no colour is written outside [src/styles/looks](src/styles/looks/README.md).
- [DESIGN.md](DESIGN.md) is the design system. Compare real examples at `/kit/` in development.
- A deploy under any Worker name other than `intentic` never reaches the live site.
- Cloudflare builds the site only when this folder or one it is made from changes. The list is in the Worker's build settings, so a new source folder has to be added there.
- When Cloudflare's monthly build minutes run out, its build of a site change fails at once. `site-behind.yml` sees that result and starts `site-publish.yml`, which builds main's site on GitHub and uploads it. To publish by hand, run **site-publish** in Apps, or `gh workflow run site-publish.yml`. It needs the Actions secret `CLOUDFLARE_API_TOKEN`, a token that can edit Workers.
- `/<verb>/<arg>` install links run a script with the argument written into it. The verbs and their patterns are in `@intentic/constants` (`one-liner.ts`), shared with the app that hands them out.
- The page counter and the AI-reader counter need `POSTHOG_KEY` (and `WIRE_SALT` for pages). Without the key nothing is counted.
- `scripts/shots/` takes every picture of the app, here and on the repository's front page. The nightly pipeline runs it and commits what changed, so nobody retakes one by hand. `catalogue.mjs` is the list, and `os.mjs` has the screen of Intentic OS on `/os/`. `programs.mjs` has the three programs on it, each retaken when its makers release another version.

## Key files

- [astro.config.mjs](astro.config.mjs): integrations, sitemap, llms.txt and the `/demo` dev proxy.
- [worker.ts](worker.ts): request routing in production.
- [wrangler.jsonc](wrangler.jsonc): the Worker's name and build.
- [src/layouts/BaseLayout.astro](src/layouts/BaseLayout.astro): the head every page shares.
- [src/components/Landing.astro](src/components/Landing.astro): the home page.
- [src/lib/worker-verbs.ts](src/lib/worker-verbs.ts): serving the install links.
- [src/lib/worker/packed-page.ts](src/lib/worker/packed-page.ts), [cache-policy.ts](src/lib/worker/cache-policy.ts): the compressed pages, and how long a browser keeps a file.

## Commands

```sh
pnpm -C _site/site dev           # /demo starts the demo on first request
pnpm -C _site/site build
pnpm -C _site/site typecheck
pnpm -C _site/site test
pnpm -C _site/site run deploy    # publish, then tell IndexNow
pnpm -C _site/site shots         # retake the pictures of the app; a name takes one
pnpm -C _site/site shots:os      # the screen of Intentic OS; shots:programs, the programs on it that are out of date
```
