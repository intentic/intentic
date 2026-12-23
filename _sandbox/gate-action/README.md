# gate-action

The GitHub Action that connects a workflow step to a sandbox: wait on a release gate, start an automation, or run an agent
with a prompt.

The `url` decides which: a `/workflows/<id>/gate` address waits for a verdict, a `/automations/<id>/fire` address sends
the event and returns, and the sandbox's address with a `token` runs the `prompt`.

## Rules

- Workflows use the public `intentic/gate-action` repository, not this folder. The release script
  `_tools/scripts/release/publish-action.sh` copies the files there, including
  [marketplace/README.md](marketplace/README.md).
- It ships as one bundle that needs no `node_modules`.
- Exit 2 is never a verdict: the setup is wrong, or a run's deadline passed.

## Key files

- [action.yml](action.yml): inputs and outputs.
- [src/action.ts](src/action.ts): reading inputs and choosing what to do.
- [src/main.ts](src/main.ts): the process.

## Commands

```sh
pnpm --filter @intentic/gate-action build
pnpm --filter @intentic/gate-action test
```
