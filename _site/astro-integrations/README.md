# astro-integrations

Build steps for intentic.dev: Markdown copies of pages, llms.txt, the docs search index, share cards, packed pages, page dates and fetched figures.

It runs in Node during the site build, never in the browser.

## Rules

- llms.txt and search read the built HTML. The parser handles only what Astro writes.
- Pages marked `noindex` stay out of llms.txt.
- A figure that cannot be fetched is `null`, and the page leaves it out. Counting commits needs a full git clone.
- `og-images` is its own entry so the drawing libraries stay out of the page bundle.
- A page whose words live in a content module must list it in `pageContent`, or its date will not move.

## Key files

- [src/index.d.ts](src/index.d.ts): every export and what it does.
- [src/llms-text.mjs](src/llms-text.mjs): llms.txt and the page copies.
- [src/docs-search.mjs](src/docs-search.mjs): the search index.
- [src/html-to-markdown.mjs](src/html-to-markdown.mjs): the shared HTML parser.
- [src/git-lastmod.mjs](src/git-lastmod.mjs): a page's date from git.
- [src/og-images.mjs](src/og-images.mjs): the share cards.
- [src/pack-pages.mjs](src/pack-pages.mjs): the pages compressed ahead of time.

## Commands

```sh
pnpm --filter @intentic/astro-integrations test git-lastmod.integration.test.mjs
pnpm --filter @intentic/astro-integrations typecheck
```
