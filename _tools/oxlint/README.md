# oxlint

The lint setup: a hook that runs after each agent edit, and extra rules that apply only to new code.

## Rules

- `pnpm lint` runs `.oxlintrc.json`. CI reports findings on changed files without failing, and applies fixes on main.
- The hook fixes what it can, then reports only findings the edit added.
- The plugin rules in `.oxlintrc.plugins.json` have a large backlog, so they are held on new code only.
- `anti-slop/` is copied from dmmulroy/anti-slop (MIT). Do not edit it, so it stays comparable.

## Key files

- [lint-edit.mjs](lint-edit.mjs): the hook.
- [added.mjs](added.mjs): finds what an edit added.
- [in-process.mjs](in-process.mjs): runs oxlint inside the hook, with no second process.
- [../../.oxlintrc.json](../../.oxlintrc.json): the rules and why each exception exists.
- [../../.oxlintrc.plugins.json](../../.oxlintrc.plugins.json): the plugin rules.
- [anti-slop/index.ts](anti-slop/index.ts): the plugin.

## Commands

```sh
node _tools/oxlint/lint-edit.mjs <file>
pnpm lint
pnpm lint:plugins   # the whole backlog
```
