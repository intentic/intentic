# local-agent

Shared plumbing for intentic command line tools on your own computer: a private state folder, start at login, and one background process.

Used by [machine](../machine) and [acp-bridge](../acp-bridge). It never runs in a sandbox. State lives in `~/.intentic/<name>`, owner-only, since it holds credentials.

## Rules

- Start at login needs no administrator rights. Only Windows' optional start before sign-in asks (one UAC prompt), and is never set up unasked.
- The systemd unit uses `KillMode=process`, so stopping the agent does not kill what it started to outlive it, such as a sandbox update.
- An agent that exits non-zero is restarted. A hang watchdog relies on this.
- A Linux agent started at boot has no display yet; call `takeSessionDisplay` before screen work.

## Key files

- [src/autostart.ts](src/autostart.ts): the login entry per system.
- [src/detached.ts](src/detached.ts): pidfiles and background start.
- [src/home.ts](src/home.ts): the state folder and secret files.
- [src/ui.ts](src/ui.ts): the terminal output, matching [the output protocol](../../docs/ops/cli-output-protocol.md).
