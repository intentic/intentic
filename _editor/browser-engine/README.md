# @intentic/browser-engine

Our own Chromium for the browser in the desktop app and Intentic OS: which version it is, how it is built, the program its windows are in, and what a build must pass.

On Linux the desktop app brings the program, fetches the engine when the browser first opens and draws with WebKitGTK until then. Intentic OS has the engine in its image. Windows has WebView2.

The engine is CEF (Chromium as a library) with our patches, on the version Chrome's extended channel serves, which gets every security fix. Every day the [workflow](../../.github/workflows/browser-engine.yml) builds what is new on GitHub's runners, checks it, and adds it to the `browser-engine` release. What such a build would fail on after its hours is [asked of every change](../../.github/workflows/browser-engine-checks.yml) here in minutes.

The browser's windows are in a program of their own, `window/`, which the app starts and directs over a socket, in the words of `wire/`.

[browser-chrome.yml](../../.github/workflows/browser-chrome.yml) does the same for sandboxes' browser: the plain program `chrome` of that Chromium, without CEF, for x64 and ARM. The sandbox [image](../../_sandbox/sandbox/image-packs/browser.Dockerfile) pins one, the daily tool bump moves it, and CI's browser jobs use it too.

## Rules

- Raise `SPEAKS` in `wire/` with every change to the words, which a test asks for. The app leaves an engine that speaks another version alone and uses WebKitGTK.
- It plays VP9, AV1, Opus and AAC-LC. A decoder of H.264, H.265 or HE-AAC takes a licence for each copy that goes out, open source or not, so the build stops if one would be in it.
- H.264 is Cisco's OpenH264, which Cisco pays the licence of: the app fetches it from Cisco ([openh264.rs](../desktop-app/src-tauri/src/browser/engine/openh264.rs)), the reader can turn it off, and `openh264.txt` is shown with it. Never put a copy of it in an engine, an image or this repository. `openh264.json` names the one an engine was checked with. Where it is not there, sites hear that H.264 does not play.
- HE-AAC plays without its highest notes, and interlaced or 10-bit H.264 not at all.
- An app fetches only the engine its own `engine.json` names, by its hash.
- A patch in `patches/` is a commit on CEF's own repository, and one that no longer fits stops the build. Chromium's go into CEF's own patch list. Its header says where it comes from: `Upstream:` and the link, or `Ours:` and why.
- A build takes from the last one on `main` every file that would compile to the same bytes ([ccache.conf](ccache.conf)), so that decides how long it takes and never what it is. Chrome's profile of how it is used is part of that, and about one version in three brings a new one, which compiles everything: we take it, as Chrome does. To build without any of it, delete the `compiled-…` artifacts.
- The `cef` crate in `window/Cargo.toml` must be of the engine's major version or a later one.
- Chromium's own payment window needs a tab of Chrome's, so pages are told there is none (`OWN_TILL` in `window/src/main.rs`) and Google Pay opens its own. The same goes for its "Continue as…" question (`OWN_SIGN_IN`): sites open their sign-in window.
- What of Chromium asks Google, or has it fetch one of Google's models, is off: writing and translating models (`OWN_MODELS` in `window/src/main.rs`), ad auctions and topics (`AD_AUCTIONS`), speech to text (`OWN_EARS`), and what it asks as it starts (`ASKS_GOOGLE`). A new Chromium may bring more: compare what it asks Google with the last.
- A page long out of sight rests (`RESTS`): nothing in it runs but for a few seconds a minute, unless it plays, is in a call, holds a lock or may notify. An app that waits for something in one must wake it first (`Page.setWebLifecycleState`).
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

## Not covered yet

Hearing of a new OpenH264 from Cisco (raise `openh264.json` by hand), hardware decoding on NVIDIA, extensions, hardware-kept sign-in keys, Windows and macOS.

## Key files

- [scripts/build.sh](scripts/build.sh): the engine's build. [scripts/chrome.sh](scripts/chrome.sh): the sandbox's browser.
- [wire/src/lib.rs](wire/src/lib.rs): what the app and the windows say.
- [window/src/windows.rs](window/src/windows.rs): a window, its strip and its pages.
- [engine.rs](../desktop-app/src-tauri/src/browser/engine.rs): the app's side.
