# desktop-app

The Tauri app for Windows and Linux that opens the editor on a folder of the user's own computer with no account, shows the hosted workspace in the same window, runs sandboxes on that computer, and has a web browser in it, which is also the screen of Intentic OS.

The main window holds two webviews: the local editor, built into the app, and the hosted workspace. Local folders are served by [local-files](../../_devices/local-files). Sandbox work goes through [`ic`](../../_hosts/ic).

## Rules

- Three layers: the app itself, then its browser, then Intentic OS ([layers.json](src-tauri/layers.json), the `desktop-boundaries` check). A lower one never names a higher one. It asks through a trait in `src-tauri/src/seams.rs`, whose default answer is an app without that layer.
- The browser is part of the app, never a program of its own: no second entry, icon or name in the system, and no offer to be the default. Whoever made it the default while the app offered that keeps it (`browser/default_app.rs`, `installer-hooks.nsh`).
- The hosted workspace and web pages in the browser are strangers: no command of the app. The workspace reaches it only through `intentic://` links. In our own Chromium it hands them over without going to them (`browser/engine/tells.rs`), since every address a page goes to starts a process. Name a webview in a capability, never a window: the window also holds remote content.
- Only a person's press switches the view or raises the window. A run that needs an answer flashes the taskbar or sends a notification.
- Browser tabs and history are files on this computer and ask no server of Intentic's. A sign-in moves to a sandbox only on a yes given that time.
- A tab is on one strip and no other. Moved to another window or monitor (`browser/moving.rs`), it goes with its page still running, and nothing of it stays behind.
- Two or three tabs can stand side by side: they share a `split` (`browser/tabs.rs`), and the address bar is about the one with the keyboard.
- What is pressed is what moves: a tab dragged onto another and rested there joins it, one pulled out of its pair leaves alone, and the seam between two moves both. A double-click on the seam, or on the divider between the pages, separates them. Where a tab comes is `_editor/web/src/features/browsers/strip/stripPlace.ts`.
- A double-click on a tab pins it or lets it go, and a middle press closes it, pinned or not. Whatever a tab has no button for, its hover names. The first of two presses never counts as one for the bar (`Folds::unsays`).
- Opening something never takes the page away to ask what: the + and its keys only ask the strip's page to list it (`Ask::NewTab`), and an act says where it goes (`beside`).
- On Intentic OS every open thing is a tab: no window floats but the app's cards, a program's own dialogs, which stay over its tab, and the small window of a video whose tab was left (`shell/programs.rs`). Each monitor has its own strip.
- There is no This computer there: the main window shows one page at a time, in a tab (`TAB_PAGES` in `windows.rs`), and the PC's sandboxes are in System settings. Repair must open with every sandbox broken.
- The Print Screen key is Intentic OS's alone: sway names the press (`sway.conf`), `shell/capture.rs` takes the screen, `src/capture` draws. Its windows lie on a layer of the compositor's, so nothing under them moves or loses the keyboard.
- Whether a screen just plugged in there has a picture is asked on one card, on a screen that is known to have one (`shell/new_screen.rs`, `src/newScreen`). It takes no keyboard: somebody may be typing.
- A program's window stays where it is while a menu of the strip hangs over it. The compositor leaves a hole in it for that, where the strip's page shows a picture of the window (`shell/programs.rs`, `shell/picture.rs`). The hole comes only once the picture is drawn.
- Whether a sandbox may use the microphone or the camera is asked on a card over everything, a full-screen game too (`shell/recording.rs`, `src/recording`). `ic` says when to ask and keeps the answer. The app never decides that itself.
- What a page has on the browser's bar (`browser/bar.rs`) it says in words; the browser draws it. A page never draws there.
- The bar folds into the tab in front over an app or a pinned site (`browser/fold.rs`). The app decides it, so a page is laid right from its first frame.
- A tab sleeps (`browser/rest.rs`) only if it can come back as it was.
- A video with sound that the person leaves while it plays goes on in a small window (`browser/small.rs`), and is back in its page with its tab. One they close stays closed. Only our own engine has that window.
- What plays stands on the bar (`browser/playing.rs`), also once it broke off by itself: what its page says of that may be under another window. `LookAt` brings that page up and closes System settings over it.
- What the person hid on a site's pages (`browser/hidden.rs`) stays on this computer, and of a private tab nowhere.
- A tab is said to slow the computer (`browser/busy.rs`) once it took half a core for three minutes in a row without being looked at, playing, in a call or an agent's. It is asked about once, and nothing is done to it unasked.
- A tab may be signed in with another of the person's accounts (`browser/accounts.rs`): cookies, storage and permissions of its own, and what opens from it stays in it. Only our own engine has them. Whatever is allowed on a site is kept under `accounts::site`, or a yes for one account becomes a yes for another.
- A hidden page in our Chromium rests without its tab going to sleep. Whatever asks one something keeps it awake meanwhile (`awake` in `browser/engine/protocol.rs`). The editor's own and an agent's never rest (`NEVER_RESTS` and `is_agents` in `browser/engine/page.rs`).
- A pinned tab keeps to its site, and starts where it was pinned (`browser/pinned_site.rs`).
- Back in a tab a page opened, with nothing before it, closes it for the tab it came from (`Tabs::returns`).
- A page read as a document (`browser/reading.rs`) runs no code of its site's and sends no cookie.
- A page is translated (`browser/translate.rs`) on this computer and only once the person asked: its words go to nobody, not even where what does it is fetched from. That is Mozilla's, of Firefox: the Bergamot engine (WebAssembly and its script) and the models, both under the MPL 2.0. They are in neither this repository nor the app, which fetches each file from Mozilla by its hash (`browser/translate/models.json`, made by `scripts/translation-models.mjs`) and keeps it unchanged. Vendor none of them. What language a page is in is told by `whatlang` (MIT).
- The sandboxes pinned to the strip are the account's (`browser/pinned.rs`, kept by `windows/prefs.rs`), not this computer's.
- What the browser's page calls must be in `capabilities/browser.json` and `browser/engine/calls.rs` too.
- A file in a browser tab is a read-only page of the app's (`document-<id>`). Name it in no capability; tell no page or agent of it.
- On Linux, the browser draws with [our own Chromium](../browser-engine) once `browser/engine/supply.rs` has fetched it, else WebKitGTK. Ask its pages anything through `browser/view.rs`.
- A tracker under a site's own name (a CNAME) is found on the pages of our own Chromium alone (`browser/blocker/cloaked.rs`). WebKitGTK judges requests by itself, and Windows' WebView2 does not say whom it asks for a name. None is looked up where a proxy is set, or where a name server is one of the internet's, which the engine may be asking over HTTPS.
- On Intentic OS that Chromium is in a container (`browser/engine/container.rs`) and may have been taken over: what it asks for beyond it (a file, a new sandbox, control of the PC) the person allows on a card the app draws itself (`windows/ask_card.rs`), never on the browser's page.
- On Intentic OS a page is printed from a sheet of the app's (`browser/printing.rs`): the engine lays the page out as a PDF, and `ic os printers` prints it. Never from the engine's own dialog, which ended the whole program. A page an agent works in gets no sheet, since nobody would answer it: its PDF is a download.
- Scanned pages are the app's until they are saved (`os_settings/scanners.rs`), so closing System settings loses none. A printer's password goes to `ic` on its standard input, and a scanner's stays in that window.
- On Intentic OS the app writes what each page uses to `$XDG_RUNTIME_DIR/usage/tabs.json` once a minute (`browser/engine/usage.rs`), for the system's telemetry. It may hold numbers and what kind of thing each is, never a title, an address or a name.
- On Intentic OS the app asks for `http://intentic.dev/` each time the computer joins a network (`shell/captive.rs`), and says nothing in it but the app's version. An answer that is not that site's is a Wi-Fi's page to sign in on, which opens in a tab and closes once the computer is online.
- Linux builds need glibc 2.39: Ubuntu 24.04, Debian 13, Fedora 40, RHEL 10, Leap 16.0 or newer. That floor is also in `tauri.conf.json`, the download page and the quickstart.
- Every cargo command needs the staged scripts and binaries, so use the package scripts, not bare `cargo`.
- A machine that installs the app over and over sets `INTENTIC_TELEMETRY_INTERNAL=1`, or counts as a user.

## Key files

- [src-tauri/src/lib.rs](src-tauri/src/lib.rs): startup, the command list, and who answers the seams.
- [src-tauri/src/setup_link.rs](src-tauri/src/setup_link.rs): every `intentic://` link and who it is believed from.
- [src-tauri/src/windows.rs](src-tauri/src/windows.rs): the two views, floating panels and navigation.
- [src-tauri/capabilities/local.json](src-tauri/capabilities/local.json): what a local window may call.
- [src-tauri/src/browser.rs](src-tauri/src/browser.rs): the browser's tabs.
- [local/main.ts](local/main.ts): the local editor's entry.

## Commands

```sh
pnpm --filter @intentic/desktop-app tauri:dev    # the app
pnpm --filter @intentic/desktop-app dev:local    # the local editor in a plain browser, :47147
pnpm --filter @intentic/desktop-app check:rust   # rustfmt, clippy, cargo test
```
