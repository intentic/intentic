# preview

Adds the Ports and Public tabs to the Sandbox hub, showing what the sandbox exposes to the internet and letting the owner forward, publish or share it.

```mermaid
flowchart LR
    ports["Listening TCP ports"] --> daemon["Daemon<br/>ports · public · share"]
    outbox["public/ folder"] --> daemon
    daemon --> ext(["preview<br/>Ports · Public tabs"])
    ext -->|"forward · publish · share"| daemon
    daemon --> web["Public addresses"]
```

- Runs in the browser, compiled into the editor app as a builtin. Both views use the `sandbox` surface, since
  their subject is the box itself.
- Ports lists every listening TCP port, attributed by the daemon and grouped into the owner's work and sandbox
  internals. Forwarding exposes a port at its `port-<slot>` hostname. The list refreshes on the daemon's `ports`
  push.
- Public lists the workspace outbox, `public/`, which is served with no auth in front. Files the daemon refuses to
  serve are listed with the reason. The manifest's `files` binding refreshes the tab when anything writes there,
  an agent included.
- Public leads with Shared links: files, folders and conversations shared as links that open while the sandbox is off,
  from an encrypted copy the platform keeps. Each row says who can open it, until when, and how often it was opened
  (who opened it, for an invite). Update re-takes the copy behind the same link, Change access opens the editor's
  Share dialog through `api.shareLinks.open`, and Stop sharing deletes the copy. The list is read when the tab opens and
  when the window is looked at again, never on a timer.
- The same tab lists conversations shared as pages: Update re-takes the snapshot behind an existing link, and
  removing a share takes the page down.
- The live app is a tab of the core Browsers view, built from
  [../../_editor/web/src/features/preview](../../_editor/web/src/features/preview); this extension only adds the
  two hub tabs.

## Key files

- [src/extension.ts](src/extension.ts) — registers the two Sandbox hub tabs.
- [src/PortsView.vue](src/PortsView.vue) — the port list and the forward action.
- [src/PublicView.vue](src/PublicView.vue) — the outbox, refused files and shared conversations.
- [src/usePorts.ts](src/usePorts.ts) — ports and forwarding through the daemon's `ports` procedures.
- [src/usePublic.ts](src/usePublic.ts) — the outbox through the daemon's `public` procedures.
- [src/useShares.ts](src/useShares.ts) — shared conversation pages through the `share` procedures.
- [src/SharedLinks.vue](src/SharedLinks.vue) — the Shared links list; [src/sharedLinkRows.ts](src/sharedLinkRows.ts) says
  what each row reads, and [src/useShareLinks.ts](src/useShareLinks.ts) reaches the `shareLinks` procedures.
