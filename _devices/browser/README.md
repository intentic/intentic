# browser

Drives a Chrome-family browser on your computer, and holds the page code Intentic's browsers share.

[`intentic-machine`](../machine) uses it for its `browser_*` tools. The [browser extension](../webext) and Intentic
Browser ([host-agents](../host-agents)) use the same in-page functions and file rules.

## Rules

- It only drives a browser it started, on a profile of its own under `~/.intentic/browser`. Whatever else answers on a
  debugging port may be somebody's own Chrome, so never adopt it.
- Everything in `src/in-page/` must stand alone, helpers inside it. It is sent into the page as source text.
- A JavaScript dialog freezes the page's scripts. Each call into the page must race the dialog opening.
- `./page` must not import DOM or Node code. The extension bundles it.

## Key files

- [src/index.ts](src/index.ts): `browser()`, every page action.
- [src/launch.ts](src/launch.ts): which browser starts, with which profile and flags.
- [src/in-page/](src/in-page): snapshot, click, select and fill, as run inside a page.
- [src/page.ts](src/page.ts): how a page is listed to an agent.
- [src/files.ts](src/files.ts): taking a file out of a page or putting one in.
- [src/measure.ts](src/measure.ts): screenshots, scripts and frame timing.
