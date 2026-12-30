# @intentic/browser-engine

Our own Chromium for the browser in the desktop app and Intentic OS: which version it is, how it is built, the program its windows are in, and what a build must pass.

On Linux the desktop app brings the program, fetches the engine when the browser first opens and draws with WebKitGTK until then. Intentic OS has the engine in its image. Windows has WebView2.

The engine is CEF (Chromium as a library) with our patches, on the version Chrome's extended channel serves, which gets every security fix. Every day the [workflow](../../.github/workflows/browser-engine.yml) builds what is new on GitHub's runners, checks it, [compares its speed](#speed) with the published one's, and adds it to the `browser-engine` release. What such a build would fail on after its hours is [asked of every change](../../.github/workflows/browser-engine-checks.yml) here in minutes.

The browser's windows are in a program of their own, `window/`, which the app starts and directs over a socket, in the words of `wire/`.

[browser-chrome.yml](../../.github/workflows/browser-chrome.yml) does the same for sandboxes' browser: the plain program `chrome` of that Chromium, without CEF, for x64 and ARM. The sandbox [image](../../_sandbox/sandbox/image-packs/browser.Dockerfile) pins one, the daily tool bump moves it, and CI's browser jobs use it too.

## Rules

- Raise `SPEAKS` in `wire/` with every change to the words, which a test asks for. The app leaves an engine that speaks another version alone and uses WebKitGTK.
- It plays VP9, AV1, Opus and AAC-LC. A decoder of H.264, H.265 or HE-AAC takes a licence for each copy that goes out, open source or not, so the build stops if one would be in it.
- H.264 is Cisco's OpenH264, which Cisco pays the licence of: the app fetches it from Cisco ([openh264.rs](../desktop-app/src-tauri/src/browser/engine/openh264.rs)), the reader can turn it off, and `openh264.txt` is shown with it. Never put a copy of it in an engine, an image or this repository. `openh264.json` names the one an engine was checked with. Where it is not there, sites hear that H.264 does not play.
- HE-AAC plays without its highest notes, and interlaced or 10-bit H.264 not at all.
- An app fetches only the engine its own `engine.json` names, by its hash.
- A patch in `patches/` is a commit on CEF's own repository, and one that no longer fits stops the build. Chromium's go into CEF's own patch list. Its header says where it comes from: `Upstream:` and the link, or `Ours:` and why. Every entry of ours in that list ends in a comma, and `git format-patch -U1` keeps the files apart: any one can be deleted alone but `0003`, which brings the comma that `0004` goes on from. The one that keeps a page with a connection open from resting hears of WebSockets only with `DisconnectWebSocketOnBFCache` off (`HANGS_UP` in `window/src/main.rs`).
- A build takes from the last one on `main` every file that would compile to the same bytes ([ccache.conf](ccache.conf)), so that decides how long it takes and never what it is. Chrome's profile of how it is used is part of that, and about one version in three brings a new one, which compiles everything: we take it, as Chrome does. To build without any of it, delete the `compiled-…` artifacts.
- The `cef` crate in `window/Cargo.toml` must be of the engine's major version or a later one.
- Chromium's own payment window needs a tab of Chrome's, so pages are told there is none (`OWN_TILL` in `window/src/main.rs`) and Google Pay opens its own. The same goes for its "Continue as…" question (`OWN_SIGN_IN`): sites open their sign-in window. A page may put a video in a window of its own, and nothing else (`ANY_WINDOW`).
- What of Chromium asks Google, or has it fetch one of Google's models, is off: writing and translating models (`OWN_MODELS` in `window/src/main.rs`), ad auctions and topics (`AD_AUCTIONS`), speech to text (`OWN_EARS`), and what it asks as it starts (`ASKS_GOOGLE`). A new Chromium may bring more: compare what it asks Google with the last.
- A page long out of sight rests (`RESTS`): nothing in it runs but for a few seconds a minute, unless it plays, is in a call, holds a lock or may notify. An app that waits for something in one must wake it first (`Page.setWebLifecycleState`). Its live connections stay open meanwhile (`HANGS_UP`).
- Chromium's own page about a bad certificate stays, since only it can let somebody go on. The app takes one line out and puts its own way back in, by names `windows.ts` checks (`MADE_OURS` in the app's `engine/page.rs`).
- The browser writes no core dumps: a crashed page is reported only once its dump is written.
- Checks run as an ordinary user with the page sandbox on, which on Ubuntu takes an AppArmor profile.
- The graphics chip decodes VP9 and AV1, and by our choice no H.264, where the system has libva and the chip's driver, which Intentic OS brings for Intel and AMD ([desktop.nix](../../_hosts/os/nix/desktop.nix)). Protected video is always the processor's.
- Protected video plays from the second start on: the engine fetches Google's Widevine itself ([decoder.rs](window/src/decoder.rs)). We never ship it. Sites get its software level, which some limit to a lower resolution.

## Commands

- `pnpm target`: the engine and the `chrome` we should be on today.
- `node scripts/check/patches.ts`: do the patches, CEF's own too, fit that Chromium? A few minutes.
- `scripts/check/rehearse.sh`: a build's steps, on a Chromium of one file.
- `scripts/check/run.sh <engine>`: can this engine carry the browser's window?
- `scripts/openh264.sh <file>`: Cisco's decoder, for `OPENH264_LIBRARY` when an engine is checked.
- `scripts/newest.sh <folder>`: the newest published engine.
- `scripts/program.sh <folder>`: what an app built from this checkout carries, for `INTENTIC_BROWSER_PROGRAM`.
- `scripts/browser.sh <engine> <program>`: the windows' program alone. The app uses the engine `INTENTIC_BROWSER_ENGINE` names.
- `node scripts/check/windows.ts <program> <engine> x11|wayland`: do its windows obey the app?
- `sudo node scripts/speed/compare.ts --engine <engine> --program <program> --b-engine <engine>`: is the second one slower? With `--b-program` in place of the last, is our new program? With `--b-switch=<switch>`, what does a switch cost?

## Speed

`compare.ts` runs two sides by turns: A, what people have, and B, what may replace it, each an engine, a program and switches. The side that goes first is the other one in each next round, every run has a new profile, and a round's two runs of a kind stand next to each other in time, so whatever else the computer does falls on both alike. With nothing said of B it is A against itself, which has to come out as "no difference seen".

- It measures Speedometer 3.1's score, the start up to the first page drawn, a new tab, going to a tab that is there, and the memory with 16 tabs open. When a page is drawn is read off the screen, not asked of the engine. The pages come from this computer, and nothing goes out to the network.
- Each difference is the mean of those within the rounds, of their logarithms, with Student's interval of 95% for all figures together: a run looks at five, and one in twenty would otherwise differ by chance. Slower or faster is what leaves zero out. _Finds_ says how large a difference such a run would have seen.
- How far one round is off, from nine pairs of an engine and its own copy on one busy computer of 8 processors (loads of 9 to 35), as a standard deviation: memory 1.1%, start 19%, going to a tab 20%, Speedometer 28%, a new tab 32%. A dozen rounds like those find 1.3% of memory, and of a time or the score no less than 24% to 45%. In the three pairs with the lightest load it was 1% for the start, 6% and 8% for the tabs and still 20% for Speedometer. Nine pairs are few, and a build machine may differ: go by _Finds_ in its own table. The processor time Speedometer takes was measured too and is left out, as it was no steadier than the score (22%).
- The [workflow](../../.github/workflows/browser-engine.yml) compares each engine with the published one, for 40 minutes, before it is published. On the same Chromium a slowdown stops it if all of its interval lies beyond 2% ([gate.ts](scripts/speed/gate.ts) says why 2). Then the next Chromium, or a mended patch, is what goes out, or this one after all: start the workflow by hand with `slower` ticked. With another Chromium it is a warning, for that one has security fixes. With no engine published, or where the measuring breaks, it is published and the run says so. The table is in the run's summary, every round in its artifact `speed-<engine>`.
- What it cannot tell: GitHub's runners have no graphics chip, so the processor draws all. Nothing is learnt of scrolling, video, WebGL, the chip's own work and memory, or of how long anything takes on a person's computer, only of which of two engines takes longer at the same. Nor is a profile in use, a slow disk or the network in it. Each engine is compared with the one before it alone, so slowdowns too small to be proven can add up.

## Not covered yet

Hearing of a new OpenH264 from Cisco (raise `openh264.json` by hand), hardware decoding on NVIDIA, extensions, hardware-kept sign-in keys, Windows and macOS.

## Key files

- [scripts/build.sh](scripts/build.sh): the engine's build. [scripts/chrome.sh](scripts/chrome.sh): the sandbox's browser.
- [scripts/speed/compare.ts](scripts/speed/compare.ts): the speed test. [figures.ts](scripts/speed/figures.ts): what it measures and how. [gate.ts](scripts/speed/gate.ts): what stops an engine.
- [wire/src/lib.rs](wire/src/lib.rs): what the app and the windows say.
- [window/src/windows.rs](window/src/windows.rs): a window, its strip and its pages.
- [engine.rs](../desktop-app/src-tauri/src/browser/engine.rs): the app's side.
