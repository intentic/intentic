# @intentic/browser-engine

Our own Chromium for Intentic Browser: which version it is, how it is built, the program its windows are in, and what a build must pass.

On Linux the desktop app brings the program, fetches the engine when the browser first opens and draws with WebKitGTK until then. Intentic OS has the engine in its image and no other browser. Windows has WebView2.

The engine is CEF (Chromium as a library) with our patches, on the version Chrome's extended channel serves, which gets every security fix. Every day the [workflow](../../.github/workflows/browser-engine.yml) builds what is new on GitHub's runners, checks it, and adds it to the `browser-engine` release.

The browser's windows are in a program of their own, `window/`. The app starts it and decides everything; they talk over a socket, in the words of `wire/`.

## Rules

- Raise `SPEAKS` in `wire/` with every change to the words, which a test asks for. The app leaves an engine that speaks another version alone and uses WebKitGTK.
- The engine decodes H.264 and AAC in software, as Chrome does. Both are licensed: shipping it takes Via LA's licences.
- An app fetches only the engine its own `engine.json` names, by its hash.
- A patch in `patches/` is a commit on CEF's own repository, and one that no longer fits stops the build. Changes to Chromium go into CEF's own patch list.
- The `cef` crate in `window/Cargo.toml` must be of the engine's major version or a later one.
- The browser writes no core dumps: a crashed page is reported only once its dump is written, which can take a minute.
- Checks run as an ordinary user with the page sandbox on. On Ubuntu that takes an AppArmor profile, never `--no-sandbox`.

## Commands

- `pnpm target`: the engine we should be on today.
- `scripts/check/run.sh <engine>`: can this engine carry the browser's window?
- `scripts/newest.sh <folder>`: the newest published engine. Needs no sign-in to GitHub.
- `scripts/program.sh <folder>`: what an app built from this checkout carries, for `INTENTIC_BROWSER_PROGRAM`.
- `scripts/browser.sh <engine> <program>`: the windows' program alone. `INTENTIC_BROWSER_ENGINE=<engine>` makes the app use that engine.
- `node scripts/check/windows.ts <program> <engine> x11|wayland`: do its windows obey the app?

## Not covered yet

Hardware decoding, protected video, extensions, find in page, hardware-kept sign-in keys, Windows and macOS.

## Key files

- [scripts/build.sh](scripts/build.sh): the build, in stoppable parts.
- [wire/src/lib.rs](wire/src/lib.rs): everything the app and the windows say to each other.
- [window/src/windows.rs](window/src/windows.rs): a window, its strip and its pages.
- [engine.rs](../desktop-app/src-tauri/src/browser/engine.rs): the app's side.
