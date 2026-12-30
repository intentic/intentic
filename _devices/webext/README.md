# webext

The browser extension that lets a sandbox's agents work in your own signed-in browser, on the sites you allow.

It runs in Chrome, Edge, Brave and Opera, and holds one outbound connection to each sandbox it is paired with. Every
allow or refuse is decided in [policy.ts](src/background/policy.ts). The same extension also saves and fills passwords
through [Passwords](../keyring) on this computer.

## Rules

- Keep new permissions optional. A required one that adds a warning disables the installed extension until the person
  accepts it.
- The browser closes the popup when its permission dialog opens. Hand the work to the service worker before asking.
- The worker holds no state and is stopped when idle, or when one call runs past 5 minutes. Keep state in
  `chrome.storage.local` and wait in short rounds.
- The wait deadlines must nest: `wait_for` 540 s, then the sandbox's 10 minutes, then the agent's 11.
- A page behind the person's window gets no animation frames and slow timers. Do not wait on either.
- An action that cannot tell what happened says so. The agent repeats a send it believes failed.
- A secret field's value is never read back, including a password field a site has turned into a text field.
- A native host older than the extension refuses unknown fields. Send new ones only if it lists the feature.
- A site kit breaks when its site changes. Fix the lookups in that kit's `site.ts`.

## Key files

- [src/background/main.ts](src/background/main.ts): the service worker.
- [src/background/policy.ts](src/background/policy.ts): every allow or refuse, with its message.
- [src/background/mcp.ts](src/background/mcp.ts): the tools the sandbox calls.
- [src/popup/popup.ts](src/popup/popup.ts): the popup, where every permission is granted.
- [static/look.css](static/look.css): the app's colours and buttons, as the popup and the Passwords page wear them.
- [static/manifest.json](static/manifest.json): permissions and content scripts.
- [PUBLISHING.md](PUBLISHING.md): the store release.

```sh
pnpm turbo run build --filter=./_devices/webext   # dist/, loadable unpacked
pnpm --filter @intentic/webext test
pnpm --filter @intentic/webext package            # dist.zip for the store
pnpm --filter @intentic/webext preview            # the popup, the page and the overlays in ordinary tabs
```
