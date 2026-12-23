# workspace-ignore

Decides which paths in a workspace are project files and which are machine noise, so the file tree and search agree.

```mermaid
flowchart LR
    gitignore[".gitignore files<br/>accumulated per directory"] --> scope(["IgnoreScope"])
    denylist["Built-in denylist<br/>node_modules, dist, caches"] --> scope
    reserved["refs/<br/>agent worktrees · browser profiles"] --> scope
    scope --> tree["File tree<br/>daemon"]
    scope --> search["Search<br/>text-search"]
```

- Ignored means "not part of the tracked project". Ignored directories stay listed and lazy-load, so nothing is hidden and this is not a security boundary.
- The `./constants` entry point has no Node imports, so the browser bundle shares the same lists as the daemon.
- `refs/` counts only at the workspace root. `public/` is reserved there too, but a scope does not ignore it; ask `isPublicPath`.
- A scope keeps rules as text and asks its matchers for compiled ones, because a compiled matcher remembers every path. The daemon keeps scopes forever, so it uses `passMatchers()` and releases them after each pass.
- `descend()` treats a directory without a `.gitignore` as adding no rules, and rejects when one exists but cannot be read, since reading it as empty would count everything under it as tracked.

## Key files

- [src/index.ts](src/index.ts) — `createIgnoreScope`: layered `.gitignore` matching that descends with the directory walk.
- [src/constants.ts](src/constants.ts) — the denylist, the reserved top-level directories and the scanner prune globs.
- [src/index.test.ts](src/index.test.ts) — which paths count as ignored, by example.
