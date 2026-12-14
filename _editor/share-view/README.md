# share-view

The read-only page a shared conversation is published as, built from the editor's own chat components and served to anyone who has the link.

```mermaid
flowchart LR
    dialog["Editor<br/>ShareLinkDialog"] --> daemon["Sandbox daemon<br/>share-publish.ts"]
    build(["share-view<br/>dist/"]) -->|"copied once"| viewer["public/conversations/_viewer/<br/>shared assets"]
    daemon -->|"payload written into index.html"| page["public/conversations/id/<br/>page + pictures"]
    viewer --> reader["Recipient's browser"]
    page --> reader
```

- **Same rendering as the editor.** Vite compiles the editor's markdown engine, figures and tool cards straight from
  [web](../web) and [ui](../ui) sources, without its router, daemon client or stores. `ShareApp.vue` adds only the
  bubbles, thinking folds and day markers. Some of that code reaches the app's runtime config as it loads, which a
  share page has none of, so `vite.app-environment.ts` hands it a blank one (no API, no sign-in, analytics off).
- **No network, no state.** The daemon embeds the conversation as JSON in the page's
  `<script id="intentic-conversation">` block, and `payload.ts` parses it with the same schema. The page stores no
  preference, so the reader's OS picks the colour scheme and the browser picks the language.
- **Nothing to click through.** Tool cards reach only their own copied pictures (`shareSurface.ts`); file links,
  shells and delegations draw as plain records. The page is marked `noindex`.
- **Pages the agent showed.** Each one the conversation still stands on is published beside it as
  `files/page-<n>.html`, masked like the rest and sealed off the network. It is drawn in a frame with an opaque origin
  that is told its height by the page itself. None is published while the privacy shield is on (`share-payload.ts`).
- **Also mounted by a shared link.** `mount.ts` (`./mount`) mounts the same page on another page's element, given a
  conversation already parsed and a `ShareHost` (`shareHost.ts`) that names each picture's address and frames each
  page. [share-viewer](../share-viewer) uses it for a conversation shared as a link, whose files are decrypted in the
  reader's browser; the published page uses `publishedHost`, where a path is its own address.
- **Fixed base.** The build's `base` is `SHARE_VIEWER_BASE` from `@intentic/sandbox-contract/share-paths`, so every
  share loads one copy of the assets. The daemon resolves `dist/` through this package's `./page` export, so a share
  fails until the package is built.

## Key files

- [src/main.ts](src/main.ts) — boot: catalogs, language, mount, and only the UI pieces the page needs.
- [src/ShareApp.vue](src/ShareApp.vue) — the transcript as a record, from the app's own components.
- [src/payload.ts](src/payload.ts) — reads and validates the embedded conversation.
- [src/shareSurface.ts](src/shareSurface.ts) — what a tool card may reach from a published page.
- [src/mount.ts](src/mount.ts) — the page mounted by another one, for a conversation shared as a link.
- [vite.config.ts](vite.config.ts) — the fixed base and the source aliases into the editor.
- [vite.app-environment.ts](vite.app-environment.ts) — the blank app config both share pages build with.

## Commands

```sh
pnpm --filter @intentic/share-view build
pnpm --filter @intentic/share-view test
```
