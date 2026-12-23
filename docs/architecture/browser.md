# Intentic Browser

Intentic Browser is the person's own browser on their own computer: web pages with their own sign-ins, in tabs and a window of its own, needing no sandbox, no account and no server of Intentic's.

```dag
{ "title": "One browser, drawn in two places, with one door for agents", "direction": "LR",
  "nodes": [
    { "id": "window", "label": "Intentic Browser", "note": "its own window and icon", "accent": "1" },
    { "id": "tile", "label": "Browser on This computer", "note": "a tile on the rail", "accent": "1" },
    { "id": "app", "label": "Desktop app", "note": "tabs, history, permissions", "accent": "1" },
    { "id": "page", "label": "Web page", "note": "a webview of its own", "accent": "neutral" },
    { "id": "agent", "label": "Agent on this computer", "note": "asks on a card", "accent": "neutral" },
    { "id": "away", "label": "Agent in a sandbox", "note": "asks in the browser", "accent": "neutral" }
  ],
  "edges": [
    { "from": "window", "to": "app" }, { "from": "tile", "to": "app" },
    { "from": "app", "to": "page" }, { "from": "agent", "to": "app", "dashed": true },
    { "from": "away", "to": "app", "dashed": true }
  ] }
```

## A thing runs in a place

Intentic opens files, web pages and terminals, and each of them runs somewhere: on this computer or in a sandbox. That place is what separates one from another, and not whether AI is involved. An agent is someone the person lets in, wherever the thing runs.

So there is one app and one install, and it is not split into a viewer and an agent product. The system lists it twice, because people reach for a browser and for a workspace at different moments:

- **Intentic Browser** opens straight onto a web page. No rail, no chat. It is what "Make this my default browser" registers.
- **Intentic** opens the workspace, where Browser and Terminal are tiles on This computer's rail beside its files.

Five rules follow, and every part of the browser keeps them.

1. **Every tab has a place, and stays in it.** A tab in a sandbox's browser runs in that sandbox. A tab here runs here. The two are drawn by the same parts and kept in different lists.
2. **A sign-in never moves between places by itself.** "Open in your browser" on a sandbox's tab carries the address and nothing else. "Open in <sandbox>" on a tab here does the same, and takes the sign-in along only on a yes given that time.
3. **The browser works with everything else down.** It loads no page of the hosted editor and asks no server of ours anything: its tabs, history and bookmarks are files on this computer.
4. **Agents come in by one door.** They are allowed site by site, and one press pauses all of them.
5. **A web page gets nothing of the app's.** Its webview is in no capability file, so no command of the app answers it, and its cookies are kept apart from every page of the app.

## How a page is drawn

The editor's own parts draw the tab strip, the address bar and the new tab ([`LocalBrowser.vue`](../../_editor/web/src/local/browser/LocalBrowser.vue)). They leave a rectangle and tell the app where it is. The app lays the front tab's webview over it ([`pages.rs`](../../_editor/desktop-app/src-tauri/src/browser/pages.rs)) and keeps the tabs ([`browser.rs`](../../_editor/desktop-app/src-tauri/src/browser.rs)), so a reload of the strip loses none.

No HTML can be drawn over another webview. When a menu or a dialog has to lie over the page, the page's picture takes its place first and the page comes back when the menu closes. A tooltip is too brief for that, so a tab's is one line high and fits above the page.

A page asks GTK for room as wide as its own content, and GTK lets it grow to that, over the chat beside it. So on Linux the webview is held off all four sides of the window and has no size of its own to grow from.

The keyboard follows the tab in front: into its page, or into the address bar on a new tab, and into the browser as it is opened. An agent's work never moves it.

Tabs come back after a quit, an update or a crash, and load when they are looked at. A window the person closed does not come back by itself; Ctrl+Shift+T reopens it. A pinned tab stands first, narrow, and is not closed by closing the others.

A page whose process ends says so in its own tab, with a Reload. The other tabs go on. On Windows the app's own pages share one process apart from the web's, and when that one ends the windows are built again with their tabs ([`rebuild.rs`](../../_editor/desktop-app/src-tauri/src/windows/rebuild.rs)).

## What a site may use

The engines ask the app when a page wants the camera, the microphone, the location or notifications, and the app asks the person in a row under the address bar ([`permissions.rs`](../../_editor/desktop-app/src-tauri/src/browser/permissions.rs)). Block and Allow are kept for that site and shown on its site card, where they are taken back; "This time" lasts until the tab leaves the site.

## A private window

Its pages share a session of their own, which ends with the last of them. Nothing opened there reaches the history or the tabs that come back, and no password is saved from it, though a saved one can be filled. Extensions do not run in it, agents are not told it is there, and what a site is allowed in it ends with it.

## Passwords

Saving, filling and bringing passwords over from another browser are [Intentic Passwords'](../../_devices/keyring/README.md), which already does it for Chrome through the extension. This browser runs the extension's own script on a sign-in page ([`intentic-browser.ts`](../../_devices/webext/src/content/intentic-browser.ts)) and passes what it says to the same native messaging program a Chrome would start ([`passwords.rs`](../../_editor/desktop-app/src-tauri/src/browser/passwords.rs)). So there is one vault, and one set of rules about who sees it.

The script runs in a world the page has no view of, and only in a tab's top frame. The app says which site is asking, from the tab's own address and never from the page's word.

## Extensions

On Windows, extensions from the Chrome Web Store and the Edge Add-ons run here. WebView2 runs an unpacked one and has no store, no toolbar and no updates, so those are ours ([`extensions.rs`](../../_editor/desktop-app/src-tauri/src/browser/extensions.rs)):

- **The offer stands on the store's own page.** A row under the address bar says what the extension reaches before it is added. The package comes from the store's download address, and its signature is checked against the id it was asked for.
- **An extension's button opens its panel**, a webview of its own under the button. The engine counts every webview as a window, so an extension asking for "the tab in front" would be told of its own panel. A shim in the panel gives it the page behind.
- **Updates are looked for by the app**, and one that asks for more than before waits for the person.

WebKitGTK runs none. Its content rules could block ads, and nothing more.

## The engine is the system's

WebView2 on Windows, WebKitGTK on Linux. The plan was one Chromium of our own (CEF) everywhere, and measuring it changed that (2026-12-22):

| | H.264, AAC | Widevine | Passkeys | Security updates |
| - | - | - | - | - |
| WebView2 (Windows 11) | yes | yes | yes | Microsoft's, by itself |
| WebKitGTK 2.54 (Linux) | with the system's GStreamer plugins | no | no | the distribution's |
| Stock CEF (Linux) | no | no | the API, no authenticator built in | ours to ship, every time |

A main browser that cannot play most video is no main browser, and one whose security fixes wait for our release is a worse one. The codecs are missing from the stock build of CEF, not from Chromium. Everything that differs between engines is in `pages.rs`, so a Chromium built with them can replace WebKitGTK there later.

### A page's process on Linux

WebView2 keeps each page's process in a sandbox by itself. WebKitGTK does when it is told to, so the app tells it: the page's process then sees nothing of the person's home but its cache folder, and reaches the network only through WebKit's network process, which stays outside ([`page_sandbox.rs`](../../_editor/desktop-app/src-tauri/src/page_sandbox.rs)). It needs bubblewrap to start, which Ubuntu allows only for a program AppArmor names, so the deb brings that profile. Where bubblewrap does not start the pages run without a sandbox, and the app's log says so. They do in the AppImage, whose WebKit bubblewrap cannot reach.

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
- **The page cannot see the agent's scripts.** They run in a world apart from the page's own variables. Intentic's own pages, and those of a sandbox let in here, are never open to agents at all.

This is consent, not a wall. An agent on this computer runs as the person, so one set on getting round the door could read the browser's files from disk. Work that needs a wall belongs in a sandbox.

### A sandbox's agents

A sandbox reaches this browser as it reaches Chrome through the extension, over the same protocol, so its daemon does not know the two apart. The file server dials the sandbox and serves the tools on that connection ([`sandbox-links.ts`](../../_devices/host-agents/src/browser/sandbox-links.ts)); nothing here listens for one.

```dag
{ "title": "A sandbox's agent, and who says yes", "direction": "LR",
  "nodes": [
    { "id": "sandbox", "label": "Sandbox", "note": "the agent, and its card's switches", "accent": "neutral" },
    { "id": "server", "label": "File server", "note": "dials out · holds the switches", "accent": "neutral" },
    { "id": "app", "label": "Desktop app", "note": "keeps the pairing, the sites, the asks", "accent": "1" },
    { "id": "agents", "label": "Agents card", "note": "Read · Read & act · No", "accent": "1" }
  ],
  "edges": [
    { "from": "server", "to": "sandbox" }, { "from": "server", "to": "app" }, { "from": "app", "to": "agents" }
  ] }
```

- **The person lets a sandbox in here, not there.** The workspace's Connect dialog opens `intentic://browser-pair`. Any web page can open such a link, so the app asks in this browser first and redeems the code only on that yes. The token stays in a file only the person can read ([`sandboxes.rs`](../../_editor/desktop-app/src-tauri/src/browser/sandboxes.rs)), and no page is ever sent it.
- **A question is asked in the browser** ([`asking.rs`](../../_editor/desktop-app/src-tauri/src/browser/asking.rs)), since the chat it came from is somewhere else. The Agents card opens with who asks, the site and the reason. With no browser in sight it is a notification, and nothing is brought to the front.
- **A question waits 45 seconds, then says nobody answered.** One about a site stays on the card for ten minutes, so an answer that comes late still counts when the agent tries again. A No is not asked over for a quarter of an hour.
- **A yes about a site is a standing one**, in the same list as the yeses given to agents here. The card in the sandbox can switch reading, acting, pictures and sign-ins off; it cannot switch off being asked about money, passwords and deletion.
- **Pause stops these agents too**, and their sandbox is told, so the agent hears why.
- **Disconnect forgets the token here.** A sandbox that takes the token back is forgotten the same way.

### A tab sent to a sandbox

"Open in <sandbox>" on a tab opens its address in that sandbox's own browser and brings the workspace forward on it ([`send.rs`](../../_editor/desktop-app/src-tauri/src/browser/send.rs)). The dialog asks each time whether the sign-in goes too, and says that the sandbox will then be signed in as the person. What goes is what the browser would send that one host, never a sibling site's ([`cookies.rs`](../../_editor/desktop-app/src-tauri/src/browser/cookies.rs)). A sandbox too old to take a page opens its Browsers page on the address, and says the sign-in stayed here.

## What is not here

- A sandbox's agent has no `lend_site`, `save_media`, `upload_file` or page scripts here. It has them in Chrome or Edge, through the extension.
- A sign-in goes to a sandbox as cookies. A site that keeps its session in the page's own storage has to be signed in to again there.
- Extensions on Linux: WebKitGTK has no such thing.
- Two things an extension may do in Chrome and not here: put an item in the page's menu, and show a number on its button.
- macOS. The engine file has a stub for it.
- The web app and the phone apps draw no pages of their own: an iframe is refused by most sites. They show a sandbox's browser.

Checked by hand in the built app on Windows 11 and on Linux (2026-12-22): tabs and windows, passwords against a stand-in vault, permission questions, private windows, a crashed page, and a sandbox's agent from pairing to a refused payment. Extensions were checked with uBlock Origin Lite alone. Google's sign-in with a real account has been tried on neither.
