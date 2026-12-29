# site-content

The words, page trees and page metadata of intentic.dev, as typed data apart from the markup.

Only [site](../site) reads it, at build. Modules are imported as source (`@intentic/site-content/docs`), so there is nothing to build.

## Rules

- A new docs page is an entry in its tree plus a page under `_site/site/src/pages/`.
- Prices, tiers and addresses come from `@intentic/constants`, so the site cannot state a figure the product does not use.
- Every "start in your browser" link uses `HOSTED_START_URL`, which keeps the visitor's choice of a cloud sandbox through sign-in.
- On a comparison page, `verifiedOn` is when its sources were last read, not when it was published.

## Key files

- [src/docs.ts](src/docs.ts): the `/docs` tree.
- [src/page-meta.ts](src/page-meta.ts): title, description and publish date for each path.
- [src/nav.ts](src/nav.ts): the top bar, phone menu and footer.
- [src/site.ts](src/site.ts): addresses and the one wording of what intentic is.
- [src/landing.ts](src/landing.ts): the home page's words.
- [src/compare.ts](src/compare.ts): the comparison shelf. One page per file in [src/compare/pages](src/compare/pages).

## Commands

```sh
pnpm --filter @intentic/site-content typecheck
```
