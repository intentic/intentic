# constants

Ports, paths, addresses, limits and prices that several packages must agree on.

## Rules

- The index imports nothing from Node, so the web app and site can bundle it. `repoRoot` and `packageRoot` are in `./node`; use them instead of counting `../..`.
- The `.mjs` modules have `.d.mts` types so checks and scripts can run them before any install or build.
- `heavy-rules.cjs` says which commands queue for memory. A repository adds its own in `.intentic/heavy.json`.
- `WORKSPACE_ROOT` and `HISTORY_ROOT` are only defaults. A running sandbox reads its own.
- An exception to a check is `// allow(<check>): <reason>` on the line, or `Allow: <check> — <reason>` in the commit.

## Key files

- [src/index.ts](src/index.ts): ports, paths, origins and install scripts.
- [src/hosted-tiers.ts](src/hosted-tiers.ts): hosted machine sizes and prices.
- [src/profile.ts](src/profile.ts): arrival profiles shared by site, app and platform.
- [src/vocabulary.mjs](src/vocabulary.mjs): retired words and their replacements.
- [src/memory-room.mjs](src/memory-room.mjs): whether there is room to start a command.

## Commands

```sh
pnpm --filter @intentic/constants test
```
