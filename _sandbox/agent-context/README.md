# agent-context

What a coding agent is told as a session opens, and the per-session readings that show whether it helped, read by the sandbox daemon and its benches.

It builds the project map an agent gets on its first turn, scores each turn's tool calls, and compares conversations with and without a feature.

## Rules

- Nothing here knows the daemon's event shapes, settings or paths. The daemon and the benches both adapt onto `createTurnMetrics`, so they count alike.
- Readings count the main agent's calls only. A subagent's calls count toward the turn and nothing is read off them.
- A child spawned by another conversation gets no map and no experiment arm.
- `workspace-map` recomputes from the filesystem every time and stays within 1,400 characters.

## Key files

- [src/workspace-map.ts](src/workspace-map.ts): the project map.
- [src/turn-metrics.ts](src/turn-metrics.ts): the per-turn record of calls.
- [src/arm-stats.ts](src/arm-stats.ts): comparing the two arms.
- [src/capability-use.ts](src/capability-use.ts): which rarely used tools a turn reached for.
- [src/claude-transcript.ts](src/claude-transcript.ts): Claude Code session files as turns.
