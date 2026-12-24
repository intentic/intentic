# terminals

A person's own shells on a pseudo-terminal, each with a hub that any number of viewers can join and leave, with no network in it.

Two programs use it. [remoted](../..) carries a terminal to a sandbox's viewer, and the desktop app hands one to its Terminal on This computer. So a shell opened either way has the same program, screen, history and size rules.

## Rules

- It exists twice. remoted builds the Blood here, over [vt100](../../../../_shared/vt100). The desktop app is a Rust program (Tauri) and builds the Rust crate `intentic-terminals` in the same folder ([terminals.rs](../../../../_editor/desktop-app/src-tauri/src/terminals.rs)). Change both together.
- Neither way in is known here. The app has no sandbox, and must not carry the code that dials one.

## Key files

Each `.blood` has a `.rs` beside it.

- [src/session.blood](src/session.blood): one terminal: its pseudo-terminal, the shared screen and the viewers' hub.
- [src/screen.blood](src/screen.blood): the screen as it stands, its snapshot for a viewer who joins, and the queries it answers itself.
- [src/pty.blood](src/pty.blood): the pseudo-terminal, over C in [shim](shim). The Rust uses `portable-pty`.
- [src/procs.blood](src/procs.blood): what runs in front, on Linux.

## Commands

```sh
blood test _devices/remoted/crates/terminals
cargo test --manifest-path _devices/remoted/crates/terminals/Cargo.toml
```
