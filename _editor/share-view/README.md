# share-view

The read-only page a shared conversation is published as, built from the editor's own chat components and served to anyone who has the link.

The sandbox writes the conversation into the page. [share-viewer](../share-viewer) mounts the same view (`./mount`) for an encrypted shared link.

## Rules

- The page has no daemon, no stores and no app settings. `vite.app-environment.ts` hands the reused code a blank config.
- Tool cards reach only their own copied pictures.
- The build has a fixed `base`, so every share loads one copy of the assets.
- The sandbox reads `dist/` through `./page`, so publishing fails until this package is built.

## Key files

- [src/ShareApp.vue](src/ShareApp.vue): the transcript.
- [src/payload.ts](src/payload.ts): reads and checks the embedded conversation.
- [src/shareSurface.ts](src/shareSurface.ts): what a tool card may reach.
- [src/mount.ts](src/mount.ts): mounting inside another page.
- [vite.config.ts](vite.config.ts): the base and the aliases into the editor.
