# host-agents

Coding agents run on the user's own computer, outside every sandbox: each harness is driven over the Agent Client Protocol and served to the editor's chat as the sandbox contract's own turns.

It runs inside the app's file server ([local-files](../local-files)). It also serves the tools of the app's browser to these agents and to sandboxes the person let into the browser.

## Rules

- Nothing contains these agents, and by the owner's choice (2026-12-30) they run without asking before each call, as a sandbox's do. "Auto-approve everything" turned off in a conversation's settings makes that one ask.
- No worktree, no landing, no subagents, no schedules, and no call to the platform: agents edit the real files, and it works when Intentic's servers are down.
- Browser tools ask on their own cards whatever the conversation allows, and money, passwords and deletion are asked every time.
- A site the person has open with a second account is a site of its own (`src/browser/site.ts`): a yes for one is none for the other.
- Sign-in belongs to the harness. Nothing here holds a credential.
- A harness that is not installed is fetched at a pinned version under the user's home, never globally.
- An agent inside a WSL distro gets no browser tools.

## Key files

- [src/host-agents.ts](src/host-agents.ts): what the file server holds.
- [src/turn.ts](src/turn.ts): one turn over a harness connection.
- [src/posture.ts](src/posture.ts): which agent mode each user choice means.
- [src/harnesses.ts](src/harnesses.ts): the harnesses that can run.
- [src/engines.ts](src/engines.ts): finding or fetching a harness.
- [src/browser/consent.ts](src/browser/consent.ts): what an agent may do in the browser.

## Commands

```sh
pnpm --filter @intentic/host-agents test
```
