# local-files

`intentic-files`, the desktop app's sidecar: it serves the folders and documents the app opens from the user's own disk to the editor's file views, over loopback, one grant per window.

It answers in the sandbox's own contract, so a local folder looks to the editor like `/work`. It also runs [host-agents](../host-agents), so chat works on a local folder.

## Rules

- Only the app grants a folder, by a line on this process's stdin. A page only presents its token.
- Any page on this computer can reach a loopback port. So every request passes a Host, Origin and token check.
- A path is checked lexically, then by its real location, so a link cannot lead out of the folder. No write follows a link.
- A document opened on its own cannot read hidden files beside it.
- A delete goes to the system's trash, or does not happen.
- Caches and kept originals go in the app's cache, never into the user's folder.
- It may import an extension only through the entries listed in `CONSUMERS` (`_tools/checks/lib/extension-deps.mjs`).

## Key files

- [src/cli.ts](src/cli.ts): the process; exits with the app.
- [src/control.ts](src/control.ts): every line the app and this process send each other.
- [src/server.ts](src/server.ts): the gates and each grant's handlers.
- [src/paths.ts](src/paths.ts): where a path may resolve.
- [src/search.ts](src/search.ts): search, by the sandbox's own [text-search](../../_agent-tools/text-search).
- [src/ripgrep.ts](src/ripgrep.ts): where its ripgrep runs.

## Commands

```sh
pnpm --filter @intentic/local-files test
pnpm --filter @intentic/local-files build
bash _tools/scripts/desktop/stage-local-files.sh   # the binary the desktop app bundles
```
