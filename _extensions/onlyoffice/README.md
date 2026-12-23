# onlyoffice

Opens Word, spreadsheet and presentation files from the workspace in an ONLYOFFICE editor, running either in the owner's browser from a bundle the sandbox downloads once, or as a document server container in the sandbox's Docker engine.

The `engine` setting picks: **browser** (default, no Docker) or **server** (needs Docker; two tabs can edit one file together). The same browser engine edits documents in the Desktop app's local folder windows.

## Rules

- The bundle is pinned by hash and served only once every file matched. It is about 200 MB, downloaded once.
- Served bundle files are cached for a year. Changing how they are served means a new serving revision.
- A file that changed on disk is never written over silently: the save gets 409 and the viewer asks.
- The listener is outside the daemon's sign-in. The editor page and `/file` need a session token.
- The editor page in `editor/` is AGPL-3.0. The MIT code talks to it only by postMessage and HTTP.
- Legacy doc, xls and ppt open view-only, as do files from a conversation's checkout.
- In the server engine a document key is retired after its final save, or the next open gets "Version changed".
- In the browser engine, a presentation's media and its poster must be named `display8image…`, or the save loses the media.
- Before the first save of a local document, the Desktop app keeps a copy of the original.

## Key files

- [src/OnlyOfficeViewer.vue](src/OnlyOfficeViewer.vue): the viewer and its notices.
- [src/server/server.ts](src/server/server.ts): the routes for both engines.
- [src/server/browser-engine.ts](src/server/browser-engine.ts): sessions and guarded writes.
- [src/server/bundle.ts](src/server/bundle.ts): the download and hash check.
- [src/server/document-server.ts](src/server/document-server.ts): the container engine.
- [src/server/local-office.ts](src/server/local-office.ts): local folders in the Desktop app.

## Commands

```sh
pnpm --filter @intentic/ext-onlyoffice build
bun scripts/browser-engine-harness.ts --workspace /tmp/oo-work
```
