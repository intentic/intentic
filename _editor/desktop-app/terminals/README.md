# app-terminals

The desktop app's own terminals, the shells of This computer, as a library the app loads (`libintentic_terminals.so`, `intentic_terminals.dll`).

The shells are [terminals](../../../_devices/remoted/crates/terminals), as [remoted](../../../_devices/remoted) opens them for a sandbox. This package keeps the app's: which folder each belongs to, who draws it, and what each viewer is sent next. The app's half is [terminals.rs](../src-tauri/src/terminals.rs).

## Rules

- Any thread may ask, and one thread runs everything: the one that calls `next`. The terminals stand still while nobody does.
- The app says only what it knows better: the folder a window shows, the viewer a page speaks as, and the variables a shell must not inherit. A name or a size comes from a page, so it is checked here.
- A page that has a megabyte still to draw is sent nothing more. When it has caught up it gets the screen as it stands, not the backlog.
- A trap ends one call, but one in `next` ends every terminal. The app then tells its pages and starts anew with the next terminal.
- Never unload the library: its threads free their memory with code of its own.
- Change a call in [exports.blood](src/exports.blood) and [library.rs](../src-tauri/src/terminals/library.rs) together. Nothing checks one against the other but the app's tests.
- It is built on Linux only, so an app built on Windows opens no terminal of the computer's.

## Key files

- [src/exports.blood](src/exports.blood): what the app calls.
- [src/open.blood](src/open.blood): opening, listing, ending and counting terminals, from any thread.
- [src/loop.blood](src/loop.blood): the one thread, and what there is to pass on.
- [src/wire.blood](src/wire.blood): what the app and its pages say, as JSON.

## Commands

```sh
_tools/blood/blood.sh test _editor/desktop-app/terminals
_tools/blood/build.sh linux-x64 _editor/desktop-app/terminals libintentic_terminals.so --emit cdylib
```
