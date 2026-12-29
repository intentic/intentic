# acp-events

Reads what an Agent Client Protocol agent says into the frames a chat draws, once, for the sandbox daemon's ACP runtime and the agents the desktop app runs on a user's own computer.

It does no work of its own: starting the agent, the turn loop and answering permissions stay with each caller ([the daemon](../sandbox/src/runtimes/acp) and [host-agents](../../_devices/host-agents)).

## Rules

- Every function is pure, with two exceptions: `proseBlocks` keeps state for one turn, and `usageLedger` for one agent process.
- Paths are read by the style of the turn's folder, not of the machine the code runs on, so a WSL harness reads correctly from Windows.
- What one vendor's agent says beyond the protocol goes in its own file under `src/dialects`, naming the CLI version it was read from. Dialects must produce frames the chat already draws.

## Key files

- [src/events.ts](src/events.ts): one `session/update` to at most one event.
- [src/tool-cards.ts](src/tool-cards.ts): the tool card every runtime builds.
- [src/modes.ts](src/modes.ts): an agent's modes and which one a turn maps to.
- [src/usage.ts](src/usage.ts): what a turn's tokens and cost were, from each place an agent may report them.
- [src/dialects/dialect.ts](src/dialects/dialect.ts): the hooks a dialect may fill.
- [src/dialects/replay.testing.ts](src/dialects/replay.testing.ts): replays recorded traffic through a dialect.

## Commands

```sh
pnpm --filter @intentic/acp-events test
```
