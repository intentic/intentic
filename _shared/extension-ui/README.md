# extension-ui

The buttons, rows, icons and other parts extensions draw with, supplied by the running editor.

It re-exports a chosen slice of `_editor/ui`. The editor hands an extension its own instances, so a view follows the
theme and shares the app's state.

## Rules

- Never bundle your own copy. Mark it external.
- A name an extension imports is part of the public API. Add it in [names.mjs](names.mjs) and record a version
  ([extension-api](../extension-api)). Removing one outside a major stops installed extensions from loading.
- A name exported by a subpath such as `./format` must also be exported by `src/index.ts`.
- `intentic-kit-check` fails on deprecated names and on design choices the kit has already made. Silence one finding
  with `allow(kit-check): <reason>`.

## Key files

- [src/index.ts](src/index.ts): every name an extension may import.
- [names.mjs](names.mjs): the runtime names, and the deprecated ones.
- [scripts/build.mjs](scripts/build.mjs): builds the published package from `_editor/ui`.
- [check/extension.mjs](check/extension.mjs): the checks behind `intentic-kit-check`.

```sh
pnpm --filter @intentic/extension-ui build
node _tools/checks/extension-kit.mjs   # every extension in this repository
npx intentic-kit-check                 # inside an extension's own repository
```
