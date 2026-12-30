# terminals

A person's own shells on a pseudo-terminal, each with a hub that any number of viewers can join and leave, with no network in it.

Two programs use it. [remoted](../..) carries a terminal to a sandbox's viewer, and the desktop app hands one to its Terminal on This computer, through [a library](../../../../_editor/desktop-app/terminals). So a shell opened either way has the same program, screen, history and size rules.

## Rules

- Neither way in is known here. The app has no sandbox, and must not carry the code that dials one.
- One thread runs a terminal: it waits for its descriptor and for `due`, and calls `turn` at either. On Windows a busy terminal's output comes by `due` alone ([src/pace.blood](src/pace.blood)): waking for each line cost more than the output. Starting a shell can take seconds, so do that on another thread and hand the session over.
- A container's shell outlives Docker's client. Whoever ends such a terminal runs what `Session.sweep` hands out, which ends the shell and its programs in the container.

## Key files

- [src/session.blood](src/session.blood): one terminal: its pseudo-terminal, the shared screen and the viewers' hub.
- [src/screen.blood](src/screen.blood): the screen as it stands, its snapshot for a viewer who joins, and the queries it answers itself.
- [src/pty.blood](src/pty.blood): the pseudo-terminal, over C in [shim](shim).
- [src/procs.blood](src/procs.blood): what runs in front, on Linux.

## Commands

```sh
blood test _devices/remoted/crates/terminals
```
