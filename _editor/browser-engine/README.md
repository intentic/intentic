# @intentic/browser-engine

Our own Chromium for Intentic Browser: which version it is, how it is built, and what a build must pass.

The app uses the engine the system has: WebView2 on Windows, WebKitGTK on Linux. This one replaces them, starting with Intentic OS, where the browser's window is the whole screen. No app uses it yet.

It is CEF (Chromium as a library) with our patches, on the version Chrome's extended channel serves. That channel changes major version every eight weeks and gets every security fix. Every day the [workflow](../../.github/workflows/browser-engine.yml) looks for a new version and builds it on GitHub's free runners, in parts of five hours.

## Rules

- `engine.json` decides about H.264 and AAC, which are licensed. `"none"` builds no decoder: such a video then needs one in the hardware, or a `libffmpeg.so` that has them in place of ours. `"built-in"` builds Chrome's, and shipping that needs the licences.
- A patch in `patches/` is a commit on CEF's own repository. One that no longer fits stops the build. Changes to Chromium go into CEF's patch list, as `0001` does.
- CEF can be behind Chrome. We build what Chrome serves, so we sometimes have to redo one of CEF's patches first, as `0003` does.
- The check runs as an ordinary user with the page sandbox on. On Ubuntu that takes an AppArmor profile, never `--no-sandbox`.
- A new need of the browser's window goes into the check before anything depends on it.

## Commands

- `pnpm target`: the engine we should be on today.
- `scripts/check/run.sh <engine folder>`: can this engine carry the browser's window? Works on any CEF download, in ten seconds after a first build of the window.
- `ENGINE_WORK=<empty folder> CEF_BRANCH=… CEF_COMMIT=… scripts/build.sh patches`: do our patches still fit?

## What is known

Stock CEF 160 passes the check on X11 and Wayland. Our own engine has not been built yet. The check does not cover hardware decoding, protected video, a real keyboard on Wayland, Windows or macOS.

## Key files

- [scripts/target.ts](scripts/target.ts): picks the version and the build settings.
- [scripts/build.sh](scripts/build.sh): the build, in parts that can be stopped.
- [scripts/check/host.cc](scripts/check/host.cc): the smallest window like the browser's.
- [scripts/check/drive.ts](scripts/check/drive.ts): the questions an engine is asked.
