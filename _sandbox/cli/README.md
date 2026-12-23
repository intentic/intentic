# cli

The `intentic` command inside the sandbox image: it prints the sandbox's own `docker run` line and creates app monorepos.

`sandbox run-command` is how `ic` asks an image how to start itself. The run rules live in `@intentic/sandbox-run`, the
monorepo templates in `@intentic/scaffold`.

## Rules

- Older sandboxes and newer `ic` versions meet here. Adding a flag `ic` requires breaks starting older images.

## Key files

- [src/app.ts](src/app.ts): the command tree.
- [src/sandbox-run/sandbox-run.command.ts](src/sandbox-run/sandbox-run.command.ts): `sandbox run-command`.
- [src/monorepo/monorepo.command.ts](src/monorepo/monorepo.command.ts): `scaffold monorepo`.
- [src/add-app/add-app.command.ts](src/add-app/add-app.command.ts): `scaffold add-app`.
