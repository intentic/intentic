# web

The Vue app the user works in, with files, chat, terminals and agents, talking to the platform for the account and straight to the sandbox daemon for everything else.

One static build serves every environment. The browser tab, the Desktop app, the iOS and Android shells and the demo (`_site/demo`) all open it. `entrypoint.sh` writes the runtime settings into `assets/js/env.js` when the container starts.

## Rules

- A directory may import values only from its own layer or a lower one. [layers.json](layers.json) names the layers; the `editor-boundaries` check enforces it. A sandbox's screens know nothing of the app's browser (`local/browser`), nor the browser of Intentic OS (`shell/os`): what starts them there hands the part in (`local/browser/strip/systemEnd.ts`).
- Workspace calls go straight to the daemon (`sandboxRpc`). The platform is only asked about the account, the sandbox list and billing.
- A window has one active sandbox. Anything about another one names its id (`sandboxScopeOf(id)`).
- A sandbox address given to an element (`src`, frame, download) goes through `client/endpoint/elementAddress.ts`, which the demo replaces.
- Work a person starts outlives the view. Keep it in the operations ledger (`workbench/operations`), never in a component. The `view-lifetime` check reads for this.
- Draw data that is not there yet with `<Await>`. A failed or held read is never an empty answer.
- A sandbox may run an older daemon. Do not rebuild a field it does not send from ones it does; say it needs an update.
- Ask `useAccess` before drawing or sending something a role could refuse.
- A new analytics event or property goes in `app/analyticsEvents/eventRegistry.ts` first.
- An open page moves to a new build while nobody is at it (`shell/quietUpdate.ts`). For a fix nobody should wait for, write the last broken release in [urgent.json](urgent.json): everyone on it or older is asked at once, in the Desktop app too.
- The dev server must stay on `https://localhost:47145`: CORS and sign-in trust only that origin.

## Key files

- [src/main.ts](src/main.ts): boot order.
- [src/router/index.ts](src/router/index.ts): every route and its guards.
- [src/client/sandbox/sandboxRpc.ts](src/client/sandbox/sandboxRpc.ts): the typed daemon client.
- [src/extension-host/loader.ts](src/extension-host/loader.ts): lists and activates extensions.
- [src/shell/WorkspaceShell.vue](src/shell/WorkspaceShell.vue): the shell around every screen.
- [vite.shared.ts](vite.shared.ts): build settings, shared with the demo.
- [vite.start.ts](vite.start.ts): the few files the start is built into.

## Commands

```sh
pnpm --filter @intentic/web dev
pnpm --filter @intentic/web test
pnpm --filter @intentic/web typecheck
```
