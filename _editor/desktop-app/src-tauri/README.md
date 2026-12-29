# src-tauri

The Rust crate behind the desktop app, owning its windows, tray, `intentic://` links, script runs and self-update.

## Rules

- Trust follows the webview label. Only the app's own pages hold capabilities (`capabilities/`). Remote content gets none and reaches the app by navigating to an `intentic://` link.
- Machine work is the public shell scripts, streamed to the Devices view. Docker is reached through its command line.
- `staged-scripts/` and `binaries/` are not in git and tauri-build fails without them. `test:rust` and `lint:rust` fill them; a bare `cargo` call does not.
- `Cargo.toml` pins a patched `glib` and an older `rust-ini`; the comments there say when to drop each.

## Key files

- [src/lib.rs](src/lib.rs): plugins, commands and what a launch opens.
- [src/tray.rs](src/tray.rs): the tray's menu, which holds what is done from it and no settings.
- [src/setup_link.rs](src/setup_link.rs): reads every link.
- [src/scripts.rs](src/scripts.rs): runs scripts and probes the Docker engine.
- [src/update.rs](src/update.rs): update checks, download and install on quit.
- [capabilities/local.json](capabilities/local.json): what a local window may call.

## Commands

```sh
pnpm --filter @intentic/desktop-app check:rust   # cargo fmt --check, clippy -D warnings, cargo test
```
