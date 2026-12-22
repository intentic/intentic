# Intentic Browser

Intentic Browser is the person's own browser on their own computer: web pages with their own sign-ins, in tabs and a window of its own, needing no sandbox, no account and no server of Intentic's.

```dag
{ "title": "One browser, drawn in two places, with one door for agents", "direction": "LR",
  "nodes": [
    { "id": "window", "label": "Intentic Browser", "note": "its own window and icon", "accent": "1" },
    { "id": "tile", "label": "Browser on This computer", "note": "a tile on the rail", "accent": "1" },
    { "id": "app", "label": "Desktop app", "note": "tabs, history, permissions", "accent": "1" },
    { "id": "page", "label": "Web page", "note": "a webview of its own", "accent": "neutral" },
    { "id": "agent", "label": "Agent on this computer", "note": "asks on a card", "accent": "neutral" }
  ],
  "edges": [
    { "from": "window", "to": "app" }, { "from": "tile", "to": "app" },
    { "from": "app", "to": "page" }, { "from": "agent", "to": "app", "dashed": true }
  ] }
```

## A thing runs in a place

Intentic opens files, web pages and terminals, and each of them runs somewhere: on this computer or in a sandbox. That place is what separates one from another, and not whether AI is involved. An agent is someone the person lets in, wherever the thing runs.

So there is one app and one install, and it is not split into a viewer and an agent product. The system lists it twice, because people reach for a browser and for a workspace at different moments:

- **Intentic Browser** opens straight onto a web page. No rail, no chat. It is what "Make this my default browser" registers.
- **Intentic** opens the workspace, where Browser and Terminal are tiles on This computer's rail beside its files.

Five rules follow, and every part of the browser keeps them.

1. **Every tab has a place, and stays in it.** A tab in a sandbox's browser runs in that sandbox. A tab here runs here. The two are drawn by the same parts and kept in different lists.
2. **A sign-in never moves between places by itself.** "Open in your browser" on a sandbox's tab carries the address and nothing else. The way back is not built.
3. **The browser works with everything else down.** It loads no page of the hosted editor and asks no server of ours anything: its tabs, history and bookmarks are files on this computer.
4. **Agents come in by one door.** They are allowed site by site, and one press pauses all of them.
5. **A web page gets nothing of the app's.** Its webview is in no capability file, so no command of the app answers it, and its cookies are kept apart from every page of the app.

## How a page is drawn

The editor's own parts draw the tab strip, the address bar and the new tab ([`LocalBrowser.vue`](../../_editor/web/src/local/browser/LocalBrowser.vue)). They leave a rectangle and tell the app where it is. The app lays the front tab's webview over it ([`pages.rs`](../../_editor/desktop-app/src-tauri/src/browser/pages.rs)) and keeps the tabs ([`browser.rs`](../../_editor/desktop-app/src-tauri/src/browser.rs)), so a reload of the strip loses none.

No HTML can be drawn over another webview. When a menu or a dialog has to lie over the page, the page's picture takes its place first and the page comes back when the menu closes. A tooltip is too brief for that, so a tab's is one line high and fits above the page.

A page asks GTK for room as wide as its own content, and GTK lets it grow to that, over the chat beside it. So on Linux the webview is held off all four sides of the window and has no size of its own to grow from.

The keyboard follows the tab in front: into its page, or into the address bar on a new tab, and into the browser as it is opened. An agent's work never moves it.

Tabs come back after a quit, an update or a crash, and load when they are looked at. A window the person closed does not come back by itself; Ctrl+Shift+T reopens it.

## The engine is the system's

WebView2 on Windows, WebKitGTK on Linux. The plan was one Chromium of our own (CEF) everywhere, and measuring it changed that (2026-12-22):

| | H.264, AAC | Widevine | Passkeys | Security updates |
| - | - | - | - | - |
| WebView2 (Windows 11) | yes | yes | yes | Microsoft's, by itself |
| Stock CEF (Linux) | no | no | not measured | ours to ship, every time |

A main browser that cannot play most video is no main browser, and one whose security fixes wait for our release is a worse one. Everything that differs between engines is in `pages.rs`, so a Chromium built with the codecs can replace WebKitGTK there later.

Intentic OS keeps [Fedora's Chromium](os.md) as its browser for the same reason. It changes over when the Linux engine plays what Chromium plays.

## Agents in the browser

An agent on this computer gets the tools the [browser extension](../../_devices/webext/README.md) gives a sandbox's agent in Chrome or Edge, under the same names: open, snapshot, read, click, fill and so on. The scripts that run in the page are one set for both ([`in-page`](../../_devices/browser/src/in-page)).

```dag
{ "title": "What one call passes", "direction": "LR",
  "nodes": [
    { "id": "harness", "label": "Claude Code, Codex, …", "accent": "neutral" },
    { "id": "door", "label": "File server", "note": "a bearer per conversation", "accent": "neutral" },
    { "id": "card", "label": "The person's card", "note": "once · conversation · always", "accent": "1" },
    { "id": "app", "label": "Desktop app", "note": "pause, sites, own tabs", "accent": "1" },
    { "id": "page", "label": "Page", "note": "a script world of its own", "accent": "neutral" }
  ],
  "edges": [
    { "from": "harness", "to": "door" }, { "from": "door", "to": "card" }, { "from": "door", "to": "app" }, { "from": "app", "to": "page" }
  ] }
```

- **A site is allowed, for reading or for reading and acting.** Once and for this conversation are the file server's to remember ([`consent.ts`](../../_devices/host-agents/src/browser/consent.ts)). Always is kept by the app and shown in the browser's own Agents card, where it is taken back ([`agent_access.rs`](../../_editor/desktop-app/src-tauri/src/browser/agent_access.rs)).
- **Money, passwords and deletion are asked about every time**, whatever was allowed before.
- **Every script names the site it was allowed on.** The app checks the tab and the script checks the page, so a page that moved to another site in between runs nothing, and the agent is not told where it went.
- **An agent works in tabs of its own.** They open behind the person's, carry a small robot, and take neither the keyboard nor the front. It may work in one of the person's tabs on an allowed site, but never sends it elsewhere or closes it.
- **The page cannot see the agent's scripts.** They run in a world apart from the page's own variables. Intentic's own pages are never open to agents at all.

This is consent, not a wall. An agent on this computer runs as the person, so one set on getting round the door could read the browser's files from disk. Work that needs a wall belongs in a sandbox.

## What is not here

- A sandbox's agent cannot reach this browser yet. It has the sandbox's own browser, and Chrome or Edge through the extension.
- Extensions, password import, pinned tabs and private windows. The first two are needed before anybody can be asked to switch.
- On Linux a site's request for the camera, the microphone or a location gets no question of ours.
- macOS. The engine file has a stub for it.
- The web app and the phone apps draw no pages of their own: an iframe is refused by most sites. They show a sandbox's browser.

Checked by hand on Linux in the built app. On Windows the code compiles, the installer's part was run under Wine, and the script route was run against Chromium; the app itself has not been driven there. Google's sign-in with a real account has been tried on neither.
