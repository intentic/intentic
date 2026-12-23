# acp-bridge

A stdio bridge that lets Zed, JetBrains or any Agent Client Protocol editor drive the agents in an intentic sandbox.

The editor runs `npx @intentic/acp-bridge` (bin `intentic-acp`). One editor session is one sandbox conversation.

## Rules

- Nothing but the protocol may write to stdout.
- Open the synced folder as the project, so `/work` paths map onto the editor's files.
- Set `INTENTIC_SANDBOX_URL` and `INTENTIC_CONTROL_TOKEN`, or run `intentic-acp login`. The token is made in the sandbox app.
- Plans, questions and permissions become editor permission requests. Other cards (browser, terminal, payment) can only be answered in the sandbox app.
- [agent-registry/agent.json](agent-registry/agent.json) is the listing for agent registries.

## Key files

- [src/cli.ts](src/cli.ts): entry point.
- [src/bridge.ts](src/bridge.ts): sessions, modes and permission requests.
- [src/translate.ts](src/translate.ts): frames to editor updates, and paths.
- [src/daemon-client.ts](src/daemon-client.ts): the sandbox routes it calls.
- [src/config.ts](src/config.ts): config and session map.

## Commands

```sh
pnpm --filter @intentic/acp-bridge test
```
