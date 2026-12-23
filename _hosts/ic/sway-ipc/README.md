# intentic-sway-ipc

The few sway IPC messages Intentic OS's desktop needs, shared by `ic` and the desktop app so a fix reaches both.

## Rules

- A window's sandbox and trust come only from the security-context engine sway attests, never from what the window says about itself. `sandbox_tier` is the one reader.
- The caller names the socket. The app reads `SWAYSOCK`, while `ic` may run from a service that has none and must find it.
- A member of [ic](..)'s Cargo workspace and a path dependency of the desktop app. Empty outside Unix.

## Key files

- [src/lib.rs](src/lib.rs): framing, messages, request, command and subscribe calls, and the sandbox tier readers.
- [Cargo.toml](Cargo.toml): the dependencies.
