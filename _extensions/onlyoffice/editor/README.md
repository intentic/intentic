# editor

The browser engine's editor page: ONLYOFFICE's offline build running in the owner's browser, reading and writing one workspace file through the extension's listener. It is AGPL-3.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)); the rest of the extension is MIT and talks to it only over postMessage and HTTP.

`src/guards/` holds runtime fixes to the offline build. They reach into minified vendor code.

## Updating the bundle

The pin is [bundle-pin.ts](../src/server/bundle-pin.ts). A new pin needs a new `id`, the archive `url`, and the `files` and `digest` of the kept tree (`treeDigest` in [bundle.ts](../src/server/bundle.ts)).

- Each patch must find its text exactly once, or the install fails.
- An installed tree is kept under its `id`: a patch added to a shipped pin reaches nobody until the `id` changes.
- Before shipping, open, edit and save one document of each type, one with an image, and a presentation with a video.

## Key files

- [src/main.ts](src/main.ts): builds the editor and wires saving.
- [src/save.ts](src/save.ts): when to save, and the conflict held for the owner.
- [src/guards/index.ts](src/guards/index.ts): every runtime fix.
