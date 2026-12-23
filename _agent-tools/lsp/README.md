# lsp

The `lsp` CLI, which renames a TypeScript symbol across its project and reports compiler diagnostics by running the native TypeScript compiler, or a Vue package's own vue-tsc, once per question.

Nothing stays running. The sandbox also calls it after a turn to type-check the changed files.

## Rules

- If a project cannot load cleanly, it says it is unavailable instead of reporting false errors, and rename refuses.
- Exit code is 0 for an answer and 2 for anything else. Messages go to stdout, because agents drop stderr.
- In a Vue package only the changed files and their direct importers are checked. A `.d.ts`, `tsconfig`, `package.json` or widely imported file is refused: that needs the full check.
- Compiler runs queue behind the sandbox's other heavy commands, since one can take several gigabytes.

## Usage

```sh
lsp rename src/app.ts createServer startServer
lsp diag src/app.ts src/routes.ts
lsp diag --changed
```

## Key files

- [src/cli.ts](src/cli.ts): the two commands.
- [src/rename.ts](src/rename.ts): finding the symbol and renaming.
- [src/checker.ts](src/checker.ts): one compiler run per project.
- [src/client.ts](src/client.ts): `diagnose`, which the sandbox calls.
- [src/vue-check.ts](src/vue-check.ts): the Vue changed-files check.
