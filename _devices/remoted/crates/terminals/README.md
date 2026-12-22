# intentic-terminals

A person's own shells on a pseudo-terminal, each with a hub that any number of viewers can join and leave, as one Rust crate with no network in it.

Two programs build it. `intentic-remoted` carries a terminal to a sandbox's viewer over its own socket
([remoted](../../README.md)), and the desktop app hands one to its Terminal on This computer over Tauri's own channel
([terminals.rs](../../../../_editor/desktop-app/src-tauri/src/terminals.rs)). So a shell opened either way has the same
program, screen, history and size rules, and neither side's way in is known here. It is split out for that: the app has no
sandbox and no uplink, and must not carry the code that dials one.

What a hub does, why the screen is kept here and how a viewer's size is settled are on [remoted's page](../../README.md).

## Key files

- [src/session.rs](src/session.rs) — one terminal: its pseudo-terminal, the shared grid and the viewers' hub.
- [src/screen.rs](src/screen.rs) — the screen as it stands, its snapshot for a viewer who joins, and the queries it answers itself.
- [src/procs.rs](src/procs.rs) — what runs in front, on Linux.
