# Intentic Browser

Intentic Browser is the person's own browser on their own computer: web pages with their own sign-ins, in tabs and a window of its own, needing no sandbox, no account and no server of Intentic's. A person who has sandboxes finds them at the left end of its tab strip.

```dag
{ "title": "One browser, drawn in two places, with one door for agents", "direction": "LR",
  "nodes": [
    { "id": "window", "label": "Intentic Browser", "note": "its own window and icon", "accent": "1" },
    { "id": "tile", "label": "Browser on This computer", "note": "a tile on the rail", "accent": "1" },
    { "id": "app", "label": "Desktop app", "note": "tabs, history, permissions", "accent": "1" },
    { "id": "page", "label": "Web page", "note": "a webview of its own", "accent": "neutral" },
    { "id": "editor", "label": "Sandboxes", "note": "the hosted editor, one to a window", "accent": "neutral" },
    { "id": "agent", "label": "Agent on this computer", "note": "asks on a card", "accent": "neutral" },
    { "id": "away", "label": "Agent in a sandbox", "note": "asks in the browser", "accent": "neutral" }
  ],
  "edges": [
    { "from": "window", "to": "app" }, { "from": "tile", "to": "app" },
    { "from": "app", "to": "page" }, { "from": "app", "to": "editor" }, { "from": "agent", "to": "app", "dashed": true },
    { "from": "away", "to": "app", "dashed": true }
  ] }
```

## A thing runs in a place

Intentic opens files, web pages and terminals, and each of them runs somewhere: on this computer or in a sandbox. That place is what separates one from another, and not whether AI is involved. An agent is someone the person lets in, wherever the thing runs.

So there is one app and one install, and it is not split into a viewer and an agent product. The system lists it twice, because people reach for a browser and for a workspace at different moments:

- **Intentic Browser** opens straight onto a web page, with [the sandboxes](#the-sandboxes-on-the-strip) a press away. It is what "Make this my default browser" registers.
- **Intentic** opens the workspace, where Browser and Terminal are tiles on This computer's rail beside its files.

Five rules follow, and every part of the browser keeps them.

1. **Every tab has a place, and stays in it.** A tab in a sandbox's browser runs in that sandbox. A tab here runs here. The two are drawn by the same parts and kept in different lists. A sandbox on the strip is a place and no tab: it does not close, move or go into the history.
2. **A sign-in never moves between places by itself.** "Open in your browser" on a sandbox's tab carries the address and nothing else. "Open in <sandbox>" on a tab here does the same, and takes the sign-in along only on a yes given that time.
3. **The browser works with everything else down.** It asks no server of ours anything: its tabs, history and bookmarks are files on this computer. The hosted editor is loaded when a sandbox is pressed, never before, and one that cannot load leaves the tabs as they were.
4. **Agents come in by one door.** They are allowed site by site, and one press pauses all of them.
5. **A web page gets nothing of the app's.** Its webview is in no capability file, so no command of the app answers it, and its cookies are kept apart from every page of the app, the sandboxes' in the same window among them.

## How a page is drawn

The editor's own parts draw the tab strip, the address bar and the new tab ([`LocalBrowser.vue`](../../_editor/web/src/local/browser/LocalBrowser.vue)). They leave a rectangle and tell the app where it is. The app lays the front tab's webview over it ([`pages.rs`](../../_editor/desktop-app/src-tauri/src/browser/pages.rs)) and keeps the tabs ([`browser.rs`](../../_editor/desktop-app/src-tauri/src/browser.rs)), so a reload of the strip loses none.

No HTML can be drawn over another webview. So a hole is cut in the page where a menu or a card lies over it, once the menu is drawn, and the page goes on around it. A dialog that takes the whole window has a picture of the page behind it. A tooltip is too brief for either, so a tab's is one line high and fits above the page.

Nothing is taken away before there is something in its place ([`stage.rs`](../../_editor/desktop-app/src-tauri/src/browser/stage.rs)). A page comes up out of sight, draws, and only then replaces the page, the new tab or the History before it. A page that needs longer than a moment gets an empty place, in the colour it is about to have. A menu that closes stays drawn, for nobody to press, the two or three frames it takes the page to be back under it ([`leaving.ts`](../../_editor/web/src/local/browser/leaving.ts)). Nothing over a page fades in or out: what is behind it is the empty place, not the page, and Chromium does not say when faded text is on screen, which the cut waits for.

A page asks GTK for room as wide as its own content, and GTK lets it grow to that, over the chat beside it. So on Linux the webview is held off all four sides of the window and has no size of its own to grow from.

The keyboard follows the tab in front: into its page, or into the address bar on a new tab, and into the browser as it is opened. An agent's work never moves it.

Tabs come back after a quit, an update or a crash, and load when they are looked at. A window the person closed does not come back by itself; Ctrl+Shift+T reopens it. A pinned tab stands first, narrow, and is not closed by closing the others.

A page whose process ends says so in its own tab, with a Reload. The other tabs go on. On Windows the app's own pages share one process apart from the web's, and when that one ends the windows are built again with their tabs ([`rebuild.rs`](../../_editor/desktop-app/src-tauri/src/windows/rebuild.rs)).

## The sandboxes on the strip

The person's sandboxes stand at the left end of the strip, before the tabs, as on [Intentic OS's bar](os.md) and drawn by the same tile: picture, presence, how many cards wait. As many stand there as fit, and the rest are behind one press ([`BrowserPlaces.vue`](../../_editor/web/src/local/browser/places/BrowserPlaces.vue)). A press moves between them as it does there (2026-12-23, the owner: "navigate sandboxes in similar way, as it's currently done in intenticOS").

| Press | Shows |
| - | - |
| Another sandbox | the same view of it: its board from a board, its Workspace from a Workspace, with web pages in between or not |
| The one in front | its settings |
| Alt+1–9 | the first nine, in the person's own order |
| + | the way to a new sandbox, over the page on screen |

What is shown is the hosted editor, under the strip where a web page goes ([`editor.rs`](../../_editor/desktop-app/src-tauri/src/browser/editor.rs)). One page to a window goes from sandbox to sandbox, so a switch loads nothing. It is on the profile the workspace is on and signed in with it, and it lists no sandboxes of its own while the strip does (`inBrowser`).

- **The address bar is a web page's** and goes while a sandbox is in front. The agents' button moves to the end of the strip, since a question can come at any time.
- **A sandbox keeps its own keys.** The browser takes only those that leave it for a tab: Ctrl+T, N, Tab and 1–9. Ctrl+W, R, L and the rest are the sandbox's.
- **A web link in a sandbox opens as a tab** of the same window.
- **A window comes back on the sandbox it was on.** Two windows are on two sandboxes, side by side.
- **The strip asks no server.** It draws the list the app keeps as a sandbox's page last told it, so a sandbox made elsewhere is there once one has been opened.

A private window shows none. Neither does the Browser tile on This computer, whose own rail holds them.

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

WebKitGTK runs none. The ones most people install first are therefore part of the browser on both systems: Intentic's own tools for [an agent](#agents-in-the-browser), the ad blocker and dark pages.

## Ads and trackers

Kept out from the first page on, in private windows too, and let in on a site with the shield in the address bar. The filter lists are the ones uBlock Origin starts with, plus one for the system's language, read by [adblock-rust](https://github.com/brave/adblock-rust), the engine Brave uses ([`blocker.rs`](../../_editor/desktop-app/src-tauri/src/browser/blocker.rs)).

| | Windows | Linux |
| - | - | - |
| A request | the engine asks us about each before it leaves | WebKit holds pages to the lists itself, as rules of its own |
| What the page is told | that it failed, or a small stand-in where the lists name one | that it failed |
| How many were stopped | shown on the shield's card | not known |

- **No list is in the app.** Each is its makers' work under their terms, so it is fetched from where they publish it and kept beside the profile ([`lists.rs`](../../_editor/desktop-app/src-tauri/src/browser/blocker/lists.rs)). Until the first fetch ends, nothing is blocked.
- **A list never runs its own code.** It can only name one of the small functions in [page-looks](../../_devices/page-looks/README.md), which are ours. The rules uBlock Origin keeps for lists it trusts are left out.
- **Those functions must run before the site's own scripts.** WebView2 takes no new script while a page is on its way, so a tab hands them over as a link is pressed or an address typed, and keeps them for the sites it was on. After a redirect they run the moment the page arrives, which can be after its first line ([`webview2.rs`](../../_editor/desktop-app/src-tauri/src/browser/blocker/webview2.rs)).
- **A frame is never held back for them.** WebView2 can stop a frame until our scripts are in it, and then stops the workers inside it too, without telling us of them: they never start, and a Cloudflare check or a payment frame hangs. A frame's functions are handed over as it sets out instead, and are there before its site has answered.
- **The page a person asked for always opens.** The lists stop what it brings along. A window it opens for an advert does not open.
- **Cookie notices** are hidden only when asked for on the shield's card, because hiding one leaves its question unanswered.

## Dark pages

A site with no dark look of its own is shown in one by an engine of ours ([page-looks](../../_devices/page-looks/README.md)). It gives each colour a new value by what it is for, and never inverts the page or lays a filter over it. The moon in the address bar turns it on for the site in front, and its card says when every other light site is dark: never, always, or while Intentic itself is.

The choice is written into the script each page starts with ([`looks.rs`](../../_editor/desktop-app/src-tauri/src/browser/looks.rs)), so a dark page is dark in its first frame, and a change needs no reload. The place it comes up in is dark before it too. A site that is dark by itself is left alone, and turning the moon off there shows its light look.

A stylesheet from another site is one a page may use and not read. The app fetches it for the engine, without the person's cookies and never from this computer's own network for a page of the internet, so a page learns nothing by it.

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
- **What an agent did is listed in the Agents card**, a sentence a call, the refused ones marked. The file server tells the app of each call as it ends ([`activity.ts`](../../_devices/host-agents/src/browser/activity.ts)), with a button's name or a page's address and never what was typed. The app keeps the newest 200 ([`activity.rs`](../../_editor/desktop-app/src-tauri/src/browser/activity.rs)). The person's own browsing is in no such list, since nothing that writes it listens to a page.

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
- **What a sandbox's agent has that one of this computer has not**: files, borrowed sign-ins, scripts and ChatGPT, as below. An agent here has the disk, and its person at the same screen.

### Files, sign-ins and ChatGPT

- **`save_media` puts what a page shows into the sandbox**, by the same rules as the extension ([`files.ts`](../../_devices/browser/src/files.ts)): 50 MB, the bytes checked against the type they claim, and from a bare address only what a site hands out as a file. The page fetches it, with its own sign-in. A file on another site that refuses the page is fetched from a page of that site, if agents may read there.
- **`upload_file` puts a sandbox's file into a page.** The person is asked every time, with its name and size. The bytes stay out of the page until they say yes.
- **`lend_site` is `connect_site` the other way round**: an account the sandbox holds signs this browser in to the site in front, so the person can finish a step only they can do. Asked every time, and on that yes the agent's tab comes to the front of its window, the one time it does. Only that one site's cookies are taken, and a cookie the engine did not keep is not counted as moved ([`send.rs`](../../_editor/desktop-app/src-tauri/src/browser/send.rs)). The file server never sees one.
- **`chatgpt_send` and `chatgpt_read`** run the [ChatGPT kit](../../_extensions/chatgpt) in a tab of the agent's own, as in the sandbox's browser and in the extension. This browser's part is [`host.ts`](../../_devices/local-files/src/chatgpt/host.ts).

### Scripts an agent writes

A sandbox's agent can write a user script and ask for it to be installed. It then runs on every visit to its sites, with the sandbox gone. Only the person's press on Install does it, with the whole code there to read, and every update is asked about again, as a diff ([`scripts.rs`](../../_editor/desktop-app/src-tauri/src/browser/scripts.rs)).

- **It runs only where its agent may read and act.** Take one of its sites back, or pause agents, and it stops from the next page on. A private window runs none.
- **Each script has a world of its own**, apart from the page and from every other script. It gets a log and a small store, and nothing else.
- **The card lists each one**: its switch, what stopped it, its last error, its code. One the person turned off stays off until they turn it on.

Two things the extension promises are not to be had here, and the agent is told so in every answer:

- **A script can send what it sees anywhere.** Chrome lets an extension hold each script to the hosts its header names. Neither engine offers that for a world, so the question on the card says "anywhere", and the extension's "update without asking" is left out: it was safe only because of those hosts.
- **`document-start` is as early as the engine allows**, which can be after the page's own first script.

### A tab sent to a sandbox

"Open in <sandbox>" on a tab opens its address in that sandbox's own browser and brings the workspace forward on it ([`send.rs`](../../_editor/desktop-app/src-tauri/src/browser/send.rs)). The dialog asks each time whether the sign-in goes too, and says that the sandbox will then be signed in as the person. What goes is what the browser would send that one host, never a sibling site's ([`cookies.rs`](../../_editor/desktop-app/src-tauri/src/browser/cookies.rs)). A sandbox too old to take a page opens its Browsers page on the address, and says the sign-in stayed here.

## What is not here

- A download that an agent's click starts goes to the person's Downloads and not to the sandbox, as it can through the extension. `save_media` is the way to a file.
- A sign-in goes to a sandbox as cookies. A site that keeps its session in the page's own storage has to be signed in to again there.
- Extensions on Linux: WebKitGTK has no such thing.
- On Linux, a stand-in for a stopped library: WebKit can only refuse a request. A site that insists on one may need to be let through.
- Two things an extension may do in Chrome and not here: put an item in the page's menu, and show a number on its button.
- Suggesting a sandbox by its name in the address bar, and dragging a tab out into a window of its own. Both are meant to come, and Intentic OS is meant to use this window as its own once it has the system's controls.
- macOS. The engine file has a stub for it.
- The web app and the phone apps draw no pages of their own: an iframe is refused by most sites. They show a sandbox's browser.

Checked by hand in the built app on Windows 11 and on Linux (2026-12-22): tabs and windows, passwords against a stand-in vault, permission questions, private windows, a crashed page, and a sandbox's agent from pairing to a refused payment. Extensions were checked with uBlock Origin Lite alone. Google's sign-in with a real account has been tried on neither. The blocker, dark pages and the menus and cards over a page were checked on both as well, frame by frame from a recording of the window (2026-12-23), and the extension's tools against a stand-in sandbox. The sandboxes on the strip were tried on Linux alone, in a debug build with the editor's demo in place of the hosted one (2026-12-23). Record it with animations on: a PC that has them off in Windows shows none of what goes wrong with a fade (start the app with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--force-prefers-no-reduced-motion`).
