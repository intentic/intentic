# vendor

Pinned copies of the first-party registry extensions the demo runs, so their views in the demo execute the same bytes an install would.

```mermaid
flowchart LR
    pins["extensions.json<br/>repo + sha"] --> sync["scripts/sync-extensions.mjs"]
    github["Extension repos<br/>on GitHub"] --> sync
    sync --> vendor(["vendor/extensions/"])
    vendor --> list["src/daemon/extensions<br/>extension list, bundles"]
    list --> views["Extension views<br/>in the demo"]
```

- `extensions.json` pins each listed extension to its repository and a full commit sha, the same commit the registry lists. A pin that is not a sha leaves that extension out of the demo with a warning.
- The sync writes each pin's `intentic-extension.json` and `dist/extension.js` into `extensions/<id>/`, which is gitignored and refetched by the demo's `dev` and `build` scripts. `--local <dir>` reads sibling checkouts instead of GitHub.
- Never edit a synced file: change the pin and re-run the sync instead.

## Key files

- [extensions.json](extensions.json) — which extensions the demo runs, at which commit.
- [../scripts/sync-extensions.mjs](../scripts/sync-extensions.mjs) — fetches manifests and bundles at the pins.
- [../src/daemon/extensions/extensionList.ts](../src/daemon/extensions/extensionList.ts) — globs the vendored manifests and serves their bundles.

## Commands

```sh
pnpm -C _site/demo sync                                   # from GitHub at the pins
cd _site/demo && node scripts/sync-extensions.mjs --local <dir>   # one checkout per extension
```
