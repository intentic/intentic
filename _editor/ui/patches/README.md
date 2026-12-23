# patches

The pnpm patches that make PrimeVue, Mermaid and Monaco draw their icons from the design system's own SVG glyphs.

## Rules

- A patch applies to one exact version, named under `patchedDependencies` in the root `pnpm-workspace.yaml`. Regenerate it with `pnpm patch` and `pnpm patch-commit` when the version changes.
- `installUi` must run before any PrimeVue control renders.
- Tests in `_editor/web` fail if an icon package comes back into the lockfile.
