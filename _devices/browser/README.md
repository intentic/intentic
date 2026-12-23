# browser

Drives a Chromium-family browser from Node over the DevTools protocol: opens pages, lists what can be clicked as numbered refs, clicks, types, hovers, selects and uploads by ref, answers dialogs, and captures, reads the console of and times the frames of what the GPU drew.

```mermaid
flowchart LR
    tools["intentic-machine<br/>browser_* tools"] --> browser(["browser()"])
    browser -->|"ensureBrowser"| binary["Brave, Chrome or Edge<br/>own profile, debugging port"]
    browser -->|"CDP over WebSocket"| tab["The agent's tab"]
    page["./page<br/>refs and rendering"] --> browser
    page --> webext["webext<br/>same vocabulary"]
    page --> agents["host-agents<br/>Intentic Browser's tools"]
```

- Runs on the user's device inside [`intentic-machine`](../machine). It never touches the user's own profile, and
  never drives a browser it did not start: `ensureBrowser` starts the OS default Chromium-family browser with a
  profile of its own under `~/.intentic/browser/<browser>` and `--remote-debugging-port=0`, so the browser picks a free
  port and writes it into that profile's `DevToolsActivePort` with the path of its own debugging target, new every
  start. A browser is reused only when the endpoint on that port answers with that very target (`ownEndpoint`);
  whatever else answers on a debugging port, 9222 included, may be somebody's own Chrome and is never adopted. Edge
  ranks below any Chromium browser someone installed by choice (`pickBrowser`).
- What runs inside the page ([`src/in-page/`](src/in-page): the snapshot's walk, click, select, and filling a field) is
  one set of functions for this driver, the browser extension ([webext](../webext)) and Intentic Browser
  ([host-agents](../host-agents)). The extension injects them with `executeScript`; the other two send their source
  text, so each stands alone, its helpers inside it. What an element is called and whether acting on it is the person's
  to say yes to (`describing.ts`) is asked by the last two alone: this driver works in a profile that is not theirs. (2026-12-21: each had its own copy, and this one still returned a password field's value in a snapshot, and
  set a field in a way React and rich editors do not hear.)
- A snapshot lists visible interactive elements as refs `e0`, `e1`, … A ref lives until the next
  snapshot, and a stale one fails with a message instead of clicking whatever sits there now. Every action takes a
  `target`, as the sandbox's browser tools do: a ref, or a CSS selector that matches exactly one element
  ([`src/actions.ts`](src/actions.ts)).
- Clicks, fills and selects run as DOM calls inside the page and fire `input` and `change`, so they survive scrolling
  and reach a framework's state. A click focuses its element first and runs with a user gesture, which a page needs
  before it opens a file chooser or a popup. Key presses go through `Input.dispatchKeyEvent`, since pages ignore
  synthetic keyboard events, in Playwright's key names or the desktop tools' ([`src/keys.ts`](src/keys.ts)). A hover is
  the one pointer event, `Input.dispatchMouseEvent` at the element's centre, since CSS `:hover` answers to nothing else.
- (2026-11-30) **What the page waits on** ([`src/watch.ts`](src/watch.ts)). A JavaScript dialog stops the page's main
  thread, so every script run in it hung for 30 s behind one. The `Page` domain is enabled on attach, its dialog events
  are kept per tab, and each call into the page races the dialog opening: an action returns the moment one opens,
  `dialog()` says which, and every read throws `DialogOpenError` until `handleDialog` answers it. A file chooser that a
  click or key opens is intercepted for that action only, kept for `setFiles`, which answers it through
  `DOM.setFileInputFiles`. A person using the window between actions gets the browser's own chooser. `navigate` and
  `back` wait for the main frame to commit before reading the page, so they never read the document being left.
  `waitForText` matches what the page shows, without case.
- (2026-11-03) **What the page looks like, logs and costs to draw**, for a web game on the device's own GPU
  ([`src/measure.ts`](src/measure.ts)). `screenshot(selector?)` captures from the compositor's surface (`fromSurface`),
  clipped to the visible page or one element and scaled by the browser to `MODEL_IMAGE_LIMITS`, after bringing the tab
  forward, since a background tab is not composited. `evaluate` runs an expression with its deadline both in the
  browser (`Runtime.evaluate`'s `timeout`) and on the wire. `frames` runs [`src/frames.ts`](src/frames.ts)'s page script:
  an optional condition polled once a frame, then N `requestAnimationFrame` intervals, a frame missing for 5 s read as
  a stall (a hidden tab), and the WebGPU adapter and unmasked WebGL renderer named. `console()` reads what the session
  collected ([`src/console.ts`](src/console.ts)): it enables Runtime and Log on attach, Chrome replays what the page
  logged before, and the newest thousand entries are kept per attached tab. The browser starts with
  `--disable-backgrounding-occluded-windows` and `--disable-renderer-backgrounding`, so a window behind the owner's
  own keeps drawing; no flag touches the GPU.
- **What the browsers a person works in themselves share** (2026-12-23), the extension and Intentic Browser: a file
  fetched out of a page or put into one, with what may be kept and every refusal ([`src/files.ts`](src/files.ts)); a
  user script's header and the texts that run around it ([`src/user-scripts/`](src/user-scripts)); and what of an
  agent's call may be read back to the person ([`src/calls.ts`](src/calls.ts)). All three were the extension's own.
- The `./page` entry point has no DOM or Node imports, so the [browser extension](../webext) renders pages with
  the same `renderPage`. An element may carry a `size` ("1672×941"), set on the pictures and videos listed, so the
  extension's `save_media` has a ref to aim at.

## Key files

- [src/index.ts](src/index.ts) — `browser()`: every page action, over the one tab and session of [src/tab.ts](src/tab.ts).
- [src/launch.ts](src/launch.ts) — which binary to start, its flags, its profile directory and how its endpoint is recognised.
- [src/in-page/](src/in-page) — what runs inside the page, here, in the extension and in Intentic Browser: numbering the elements, click, select, fill, typing a stored secret into the field in focus, and what an element is called.
- [src/files.ts](src/files.ts) — a file between a page and a sandbox: fetched in slices, checked, given to a file input.
- [src/user-scripts/header.ts](src/user-scripts/header.ts) — reads a `// ==UserScript==` header, and the rules on `@match` and `@connect`.
- [src/page.ts](src/page.ts) — `PageState`, `renderPage` and ref parsing, shared with the extension.
- [src/cdp.ts](src/cdp.ts) — the DevTools protocol subset: find tabs, attach, send, hear events.
- [src/measure.ts](src/measure.ts) — screenshots from the GPU's surface, scripts with deadlines, frame timing.
