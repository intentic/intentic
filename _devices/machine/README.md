# machine

`intentic-machine`, the one agent on your own computer: it lets a paired sandbox work there, and syncs the sandbox's folder and ports to it.

It only dials out. One resident process per environment serves device tools and folder sync. On Windows the Windows side also runs an agent in each WSL distro. It runs ic sandboxes through `ic`, passwords through [keyring](../keyring), and screens and terminals for people through [remoted](../remoted).

## Rules

- Scopes are enforced here and nowhere else. The sandbox only asks.
- One agent per computer. A second would look like a second computer to every sandbox, so setup refuses beside another account's agent.
- Forget a sandbox only on proof it is gone (a tombstone, the edge's `unknown-sandbox` verdict, or `ic`'s trash), never because it does not answer.
- Only the resident process creates sync sessions. File sync holds still while its sandbox is swapped here.
- A sandbox's own state (`.intentic`) is copied here only when that sandbox says so, one copy at a time. Turning that off keeps the copy already made.
- Never cut an `ic` swap short: stopping or upgrading the agent must leave it running.
- A stack deploy handed over whole is finished or undone here, whatever stops: the sandbox, the link, this agent or the computer. Its record on disk never holds a secret, and is kept until the sandbox has collected how it ended.
- Whatever a release stops installing gets an entry in the upkeep manifest, so old machines are cleaned up too.
- On a Windows host it keeps a reserve free on the drive and removes runner sandboxes, heaviest first, when space falls under it.
- It keeps what the sandboxes on this computer share: memory their gates admitted work into, and whose turn it is at a phone. A sandbox learns totals only, and every entry ends once its sandbox stops renewing it.
- What uses a PC on Intentic OS goes to its sandboxes only while that PC's own setting `telemetry` is `send`, and never with a sandbox's name.
- Release binaries are compiled per platform, since Bun cannot cross-compile machine code.

## Key files

- [src/commands.ts](src/commands.ts): the command line.
- [src/device/mcp.ts](src/device/mcp.ts): every tool a sandbox can call here.
- [src/device/policy.ts](src/device/policy.ts): scope checks and the folder boundary.
- [src/device/tools/stacks/operations/operations.ts](src/device/tools/stacks/operations/operations.ts): stack deploys carried out whole; the steps, and what a restart does at each, are in operation-run.ts beside it.
- [src/sync/endpoint.ts](src/sync/endpoint.ts): how a pairing reaches its sandbox.
- [src/resident/resident.ts](src/resident/resident.ts): the long-running process.
- [src/upkeep/manifest.ts](src/upkeep/manifest.ts): what old installs get put right.

## Commands

```sh
pnpm --filter @intentic/machine test
pnpm turbo run build --filter=./_devices/machine
node _devices/machine/dist/cli.js status
node _devices/machine/dist/cli.js doctor   # what upkeep would fix; --fix does it
bash _tools/scripts/build/compile-agent.sh _devices/machine native /tmp/intentic-machine
```
