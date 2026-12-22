# repo-apps

Adds the Tests and Dependencies panels to a repository in the Workspace tree: a repository's tests, with Add app for a monorepo, and a monorepo's package dependency graph, which a backend of its own reads.

```mermaid
flowchart LR
    tree["Workspace tree<br/>repository"] --> ext(["repo-apps<br/>browser"])
    ext -->|"list · add"| apps["Daemon<br/>per-repo apps"]
    ext -->|"run tests"| tmux["tmux session<br/>global terminal"]
    ext -->|"api.backend: graph · layers"| backend["repo-apps backend<br/>daemon's extension host"]
    backend -->|"reads files"| files["the repository<br/>pnpm-workspace.yaml · layers.json · repo.json"]
    apps --> tpl["App templates"]
```

- Installs from the registry as `intentic.repo-apps`, and is baked into no sandbox
  ([how it is delivered](../README.md#delivery)). It was compiled into the editor until 2026-12-14.
- The views run in the browser from `dist/extension.js`, the manifest's `entry`. The editor loads that file from the
  install as a blob and hands it `vue`, `@tanstack/vue-query` and the `@intentic/extension-*` modules, so those stay
  out of the bundle. Everything else goes inside it, the locale files and both views included: a blob has no URL a
  split chunk could load from. Both views use the `directory` surface, so they open from a repository in the
  Workspace tree.
- The backend (`src/server/`, built to `dist/server.js`, the manifest's `server`) runs in the daemon's extension host
  and reads the workspace straight from disk. It reaches no daemon route, so the manifest declares no
  `permissions.daemon`, and `permissions.sandbox` lists only the app, test, template and tree routes the views call.
- An install runs no package install or build, so `dist/server.js` bundles every dependency it has (`yaml`, `zod`,
  `@intentic/base`). It needs nothing but Node's builtins at run time.
- Tests lists a monorepo's tests by `_apps/` folder and by library (`_libs/*` and the root), with Add app, and any other
  repository's tests as one flat list. A monorepo with a deploy config or the `intent` role counts as a plain
  repository and gets no Dependencies panel. The view's id stays `apps`, its name until 1.2.0, so a pin or link to it
  still opens.
- Starting, stopping and previewing an app is the core Apps view's (`/ext/run`), which lists the same apps (a
  monorepo's `_apps/` instances and `run.json` targets) through the same daemon procedures. Until 1.2.0 this panel was
  Apps and did that too. Adding apps scaffolds from the daemon's templates in a one-shot terminal session. Those stay
  the daemon's: the same template manifest says how every app previews, which the Apps view and the preview read too.
- Every test run is its own tmux session in the one global terminal, so a second run never collides with one still
  going. Test projects are found from the shared workspace tree (`src/useTests.ts`), with no extra fetch.
- Dependencies shows a monorepo's architecture as its files state it, in three tabs. The backend reads every declared
  workspace dependency and what the dependent's own files do with it: imports a value from it, imports only its types,
  names it in a shipped file such as a Dockerfile, uses it only in tests and tool configs, or nothing at all.
  - Overview opens on the counts, the findings and every area against every other. The findings are runtime
    dependencies nothing uses, runtime dependencies only tests use, and pairs of areas that depend on each other.
  - Graph draws the packages without the edges a longer path already implies. The few packages most others use are
    chips on each card rather than lines, and packages with no line left are listed under the graph. A toggle brings
    back each one.
  - Inside opens one package. Its directories are stacked in the layers its `layers.json` declares, or in the tiers
    its own imports imply when it has none. Imports that reach up a layer, and cycles within one, are listed with
    their files and lines.
- Areas are the components of `docs/architecture/repo.json` when the repository has one, and top-level folders
  otherwise. They are ordered so the fewest edges point up the order, which is what makes an edge that does point up
  worth reading.
- The two reads (`GET graph?repo=` and `GET layers?repo=&package=`, `src/backendRoutes.ts`) answer the wire contract's
  `schemas/workspace/workspace-graph` shapes, which the extension API versions, so the browser half and a backend of
  another release read each other.
- Against a sandbox whose image predates the backend, the views read the same two answers from the daemon's own
  `GET /workspace/repos/{repo}/graph` and `/layers`, which that daemon's copy of this manifest still grants
  (`src/backendRead.ts`). From the release that brought the backend the daemon serves neither route.
- Each read answers only a repository its caller may see, as the daemon's own routes did: the backend reads who is
  asking off the request (`api.caller`, the person the daemon verified, with the workspace folders their areas come
  to), and a member fenced to areas is refused any repository outside them, one that is not there included, so the
  answer says nothing of the rest. A request no caller came with is refused. Hence `engines.intentic` `^2.53.0`.
  (2026-11-26: from the move to the backend until then, a request through `/x/<id>` carried no person and these two
  reads answered any viewer.) What it answers is package names, directories and import sites, never a file's contents.

## Key files

- [src/extension.ts](src/extension.ts) — which repositories get which panel.
- [src/TestsView.vue](src/TestsView.vue) — one repository's tests, by app and library, and Add app.
- [src/useApps.ts](src/useApps.ts) — what Add app reads and calls: the apps already there, the templates, the add.
- [src/server/server.ts](src/server/server.ts) — the backend: the graph and layers reads, and which repository ids
  it answers for.
- [src/DependenciesView.vue](src/DependenciesView.vue) — the Dependencies tabs, and the grouping they share.
- [src/depModel.ts](src/depModel.ts) — what the views derive from the graph: implied edges, hubs, areas and their
  order, findings.

## Commands

```sh
pnpm turbo run build --filter=@intentic/ext-repo-apps   # dist/extension.js and dist/server.js
pnpm --filter @intentic/ext-repo-apps test               # the models, the backend's reads, and the backend on the SDK's fake daemon
pnpm extension:standalone repo-apps                      # the folder its own repository holds
```
