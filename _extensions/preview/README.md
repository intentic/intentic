# preview

Adds the Ports and Shared tabs to the Sandbox hub, showing what the sandbox exposes to the internet and letting the owner forward a port, or update and stop anything shared.

Runs in the browser and only adds the two hub tabs. An app's preview is a tab of the Browsers view, built in [the editor](../../_editor/web/src/features/preview).

- Ports lists every listening TCP port, grouped into your work and the sandbox's own. Forwarding one gives it a public `port-<slot>` address.
- Shared lists everything shared: Live (from this sandbox) or Snapshot (a link whose encrypted copy the platform keeps). It also lists whatever is in `public/`, including files an agent put there.

## Rules

- The Shared tab keeps the view id `public` and the address `/sandbox/public`.
- Neither list polls. They refresh on the daemon's `ports` push, on writes to `public/` and when you look again.

## Key files

- [src/extension.ts](src/extension.ts): registers the two tabs.
- [src/PortsView.vue](src/PortsView.vue): the port list and forwarding.
- [src/SharedView.vue](src/SharedView.vue): the Shared tab.
- [src/sharedRows.ts](src/sharedRows.ts): merges shared links, `public/` and ports into rows.
- [src/useShareLinks.ts](src/useShareLinks.ts): the shared links and what can be done to one.
