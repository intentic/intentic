# @intentic/browser-engine

Our own Chromium for Intentic Browser: which version it is, how it is built, the program its windows are in, and what a build must pass.

On Linux the app draws Intentic Browser with it where it finds one, else with WebKitGTK. The desktop image of Intentic OS installs the newest build that passed its check and plays H.264, in which sandboxes stream their browser: none yet. Windows stays on WebView2 for now.

The engine is CEF (Chromium as a library) with our patches, on the version Chrome's extended channel serves, which gets every security fix. Every day the [workflow](../../.github/workflows/browser-engine.yml) looks for a new version and builds it on GitHub's free runners, in parts of five hours.

The browser's windows are in a program of their own, `window/`. The app starts it and decides everything; the two talk over a socket, in the words of `wire/`.

## Rules

- Raise `SPEAKS` in `wire/` with every change to the words, which a test asks for. The app leaves an engine that speaks another version alone and uses WebKitGTK.
- `engine.json` decides about H.264 and AAC, which are licensed. `"none"` builds no decoder: such a video then needs one in the hardware, or a `libffmpeg.so` that has them. `"built-in"` builds Chrome's, and shipping that needs the licences.
- A patch in `patches/` is a commit on CEF's own repository, and one that no longer fits stops the build. Changes to Chromium go into CEF's patch list, as `0001` does.
- The `cef` crate in `window/Cargo.toml` must be of the engine's major version or a later one.
- The checks run as an ordinary user with the page sandbox on. On Ubuntu that takes an AppArmor profile, never `--no-sandbox`.

## Commands

- `pnpm target`: the engine we should be on today.
- `scripts/check/run.sh <engine>`: can this engine carry the browser's window? Works on any CEF download.
- `scripts/browser.sh <engine> <folder>`: the windows' program and its engine, ready to install. `INTENTIC_BROWSER_ENGINE=<folder>/intentic-browser` makes the app use it.
- `node scripts/check/windows.ts <folder> x11|wayland`: do its windows do what the app says?

## Not covered yet

Hardware decoding, protected video, extensions, find in page, a hardware chip for the keys sites tie sign-ins to (they are in the profile's folder), Windows and macOS.

## Key files

- [scripts/build.sh](scripts/build.sh): the build, in parts that can be stopped.
- [wire/src/lib.rs](wire/src/lib.rs): everything the app and the windows say to each other.
- [window/src/windows.rs](window/src/windows.rs): a window, its strip and its pages.
- [engine.rs](../desktop-app/src-tauri/src/browser/engine.rs): the app's side.
