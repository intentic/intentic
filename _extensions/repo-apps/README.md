# repo-apps

Adds the Tests and Dependencies panels to a repository in the Workspace tree: a repository's tests, with Add app for a monorepo, and a monorepo's package dependency graph, which a backend of its own reads.

It installs from the registry as `intentic.repo-apps` and is baked into no sandbox. Starting and previewing apps is the Apps view's job.

## Rules

- The browser build is loaded as a blob, so it cannot load split chunks: bundle everything except `vue`, vue-query and `@intentic/extension-*`.
- An install runs no package install or build, so `dist/server.js` must bundle all its dependencies.
- The view id stays `apps` so old pins and links still open.
- The backend reads the disk itself, so it must refuse repositories the caller may not see (`api.caller`).
- A sandbox too old for the backend answers the graph from the daemon's own routes (`src/backendRead.ts`).

## Key files

- [src/extension.ts](src/extension.ts): which repositories get which panel.
- [src/TestsView.vue](src/TestsView.vue): tests and Add app.
- [src/DependenciesView.vue](src/DependenciesView.vue): the dependency tabs.
- [src/depModel.ts](src/depModel.ts): what the views work out from the graph.
- [src/server/server.ts](src/server/server.ts): the backend.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-repo-apps
pnpm extension:standalone repo-apps
```
