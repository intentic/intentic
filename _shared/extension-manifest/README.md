# extension-manifest

The schema of `intentic-extension.json`: what an extension adds and what it may reach.

The install dialog is written from it and the host holds the extension to it. Each thing an extension can add is one
file in [src/points](src/points).

## Rules

- Installed sandboxes parse manifests leniently; the authoring schema is strict, to catch typos.
- A new field that grants something must declare its power in the schema, or an update can add it without asking.
- The generated JSON schema is committed twice, here and on the site. Regenerate both.
- A published bundle may import only the modules the editor provides.

## Key files

- [src/manifest.ts](src/manifest.ts): the schema's outer shape.
- [src/points/index.ts](src/points/index.ts): everything an extension can add.
- [src/permissions.ts](src/permissions.ts): which sandbox routes a rule allows.
- [src/meaning.ts](src/meaning.ts): how a field declares a power.
- [src/powers-diff.ts](src/powers-diff.ts): what an update newly asks for.

```sh
pnpm --filter @intentic/extension-manifest schema   # regenerate both copies
pnpm --filter @intentic/extension-manifest test
```
