# issue-sdk

The bug reporter a website or app embeds to send crashes and written reports to a sandbox.

It works as a script tag (`sdk.js`, which adds `window.Intentic`) or as an import (`init()`). The Issues extension
receives the reports.

## Rules

- It runs on someone else's page and must never break it. Every path swallows its own errors.
- Never record keystrokes or request bodies.
- Crashes are rate limited so a render loop is not a request per frame. Written reports are never held back.
- A change here reaches customers only after the Issues extension takes a new copy of the built `sdk.js` and is
  published.

## Key files

- [src/main.ts](src/main.ts): script-tag start and `init`.
- [src/client.ts](src/client.ts): capturing and sending.
- [src/breadcrumbs.ts](src/breadcrumbs.ts): what happened before a crash.
- [src/dialog.ts](src/dialog.ts): the optional report form.

## Commands

```sh
pnpm --filter @intentic/issue-sdk build
pnpm --filter @intentic/issue-sdk test
```
