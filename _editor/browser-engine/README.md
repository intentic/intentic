# @intentic/browser-engine

Our own Chromium for the browser in the desktop app and Intentic OS: which version it is, how it is built, the program its windows are in, and what a build must pass.

On Linux the desktop app brings the program, fetches the engine when the browser first opens and draws with WebKitGTK until then. Intentic OS has the engine in its image. Windows has WebView2.

The engine is CEF (Chromium as a library) with our patches, on the version Chrome's extended channel serves, which gets every security fix. Every day the [workflow](../../.github/workflows/browser-engine.yml) builds what is new on GitHub's runners, checks it, and adds it to the `browser-engine` release.

The browser's windows are in a program of their own, `window/`, which the app starts and directs over a socket, in the words of `wire/`.

[browser-chrome.yml](../../.github/workflows/browser-chrome.yml) does the same for sandboxes' browser: the plain program `chrome` of that Chromium, without CEF, for x64 and ARM. Sandboxes still have Playwright's.

## Rules

- Raise `SPEAKS` in `wire/` with every change to the words, which a test asks for. The app leaves an engine that speaks another version alone and uses WebKitGTK.
- It plays VP9, AV1 and Opus. H.264, H.265 and AAC take a licence for each copy that goes out, so the build stops if one of their decoders would be in it, and a check asks whether sites hear that they do not play. A site that has nothing else (Netflix, X, Instagram, Twitch) plays no video.
- An app fetches only the engine its own `engine.json` names, by its hash.
- A patch in `patches/` is a commit on CEF's own repository, and one that no longer fits stops the build. Chromium's go into CEF's own patch list.
- The `cef` crate in `window/Cargo.toml` must be of the engine's major version or a later one.
- Chromium's own payment window needs a tab of Chrome's, so pages are told there is none (`OWN_TILL` in `window/src/main.rs`) and Google Pay opens its own. The same goes for its "Continue as…" question (`OWN_SIGN_IN`): sites open their sign-in window.
- Chromium's own page about a bad certificate stays, since only it can let somebody go on. The app takes one line out and puts its own way back in, by names `windows.ts` checks (`MADE_OURS` in the app's `engine/page.rs`).
- The browser writes no core dumps: a crashed page is reported only once its dump is written.
- Checks run as an ordinary user with the page sandbox on, which on Ubuntu takes an AppArmor profile.
- The graphics chip decodes VP9 and AV1 where the system has libva and the chip's driver, which Intentic OS brings for Intel and AMD ([desktop.nix](../../_hosts/os/nix/desktop.nix)). Protected video is always the processor's.
- Protected video plays from the second start on: the engine fetches Google's Widevine itself ([decoder.rs](window/src/decoder.rs)). We never ship it. Sites get its software level, which some limit to a lower resolution.

## Commands

- `pnpm target`: the engine and the `chrome` we should be on today.
- `scripts/check/run.sh <engine>`: can this engine carry the browser's window?
- `scripts/newest.sh <folder>`: the newest published engine.
- `scripts/program.sh <folder>`: what an app built from this checkout carries, for `INTENTIC_BROWSER_PROGRAM`.
- `scripts/browser.sh <engine> <program>`: the windows' program alone. The app uses the engine `INTENTIC_BROWSER_ENGINE` names.
- `node scripts/check/windows.ts <program> <engine> x11|wayland`: do its windows obey the app?

## Not covered yet

Hardware decoding on NVIDIA, extensions, hardware-kept sign-in keys, Windows and macOS.

## Key files

- [scripts/build.sh](scripts/build.sh): the engine's build. [scripts/chrome.sh](scripts/chrome.sh): the sandbox's browser.
- [wire/src/lib.rs](wire/src/lib.rs): what the app and the windows say.
- [window/src/windows.rs](window/src/windows.rs): a window, its strip and its pages.
- [engine.rs](../desktop-app/src-tauri/src/browser/engine.rs): the app's side.
