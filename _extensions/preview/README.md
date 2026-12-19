# preview

Adds the Ports and Shared tabs to the Sandbox hub, showing what the sandbox exposes to the internet and letting the owner forward a port, or update and stop anything shared.

```mermaid
flowchart LR
    ports["Listening TCP ports"] --> daemon["Daemon<br/>ports · public · share"]
    outbox["public/ folder"] --> daemon
    links["Snapshots<br/>share-links"] --> daemon
    daemon --> ext(["preview<br/>Ports · Shared tabs"])
    ext -->|"forward · update · stop"| daemon
    daemon --> web["Public addresses"]
```

- Runs in the browser, compiled into the editor app as a builtin. Both views use the `sandbox` surface, since
  their subject is the box itself.
- Ports lists every listening TCP port, attributed by the daemon and grouped into the owner's work and sandbox
  internals. Forwarding exposes a port at its `port-<slot>` hostname. The list refreshes on the daemon's `ports`
  push.
- Shared is one list of everything shared, whichever way the editor's one Share dialog shared it
  ([../../_editor/web/src/features/share-links](../../_editor/web/src/features/share-links)): Live, from this sandbox
  (a conversation's page or a copy in `public/`, an app's forwarded port), or a Snapshot, an encrypted copy the
  platform keeps that opens while the sandbox is off. Each row says what it is, how it is shared and to whom; a
  snapshot also says until when and how often it was opened (who opened it, for an invite), and a file `public/`
  holds but refuses to serve says why. Update takes the copy again behind the same link (a snapshot, a page), Change
  access opens the editor's Share dialog through `api.shareLinks.open`, and Stop sharing takes it down. Whatever an
  agent or a person put in `public/` is listed too, one row per entry at its top, and the list ends with the address
  `public/` is served at. It keeps the view id `public` and its address, `/sandbox/public`.
- The list is read when the tab opens and when the window is looked at again, never on a timer; the manifest's
  `files` binding refreshes it when anything writes to `public/`, and the daemon's `ports` push when a port moves.
- An app's preview is a tab of the core Browsers view, opened from the core Apps view and built from
  [../../_editor/web/src/features/preview](../../_editor/web/src/features/preview); this extension only adds the
  two hub tabs. Ports is the detail behind every app: each port the sandbox listens on, its own included, which the
  Apps view links to.

## Key files

- [src/extension.ts](src/extension.ts) — registers the two Sandbox hub tabs.
- [src/PortsView.vue](src/PortsView.vue) — the port list and the forward action.
- [src/usePorts.ts](src/usePorts.ts) — ports and forwarding through the daemon's `ports` procedures.
- [src/usePublic.ts](src/usePublic.ts) — the outbox through the daemon's `public` procedures.
- [src/useShares.ts](src/useShares.ts) — shared conversation pages through the `share` procedures.
- [src/SharedView.vue](src/SharedView.vue) — the Shared tab: everything shared, Live or Snapshot, in one list.
- [src/sharedRows.ts](src/sharedRows.ts) — merges snapshots, conversation pages, `public/` and forwarded ports into rows.
- [src/sharedLinkRows.ts](src/sharedLinkRows.ts) — what a snapshot's row reads.
- [src/useShareLinks.ts](src/useShareLinks.ts) — snapshot links through the daemon's `shareLinks` procedures.
