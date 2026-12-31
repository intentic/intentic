# extension-api

The versioned API an extension compiles against, for its screens in the editor and its backend in the sandbox.

The editor calls `activate(api, context)`. The sandbox calls `activateServer(api)` in one Node process beside the daemon,
shared by all backends. The package is published to npm.

## Rules

- A backend reaches only the sandbox routes its manifest declares, and each extra power is declared too.
- The API only grows within a major. A member is removed only in a major, after being marked deprecated.
- Extensions may import only the parts of `@intentic/sandbox-contract` listed in [wire.ts](src/wire.ts).
- Key cached reads with `api.sandbox.readKey`, never by hand, or two extensions overwrite each other's data.
- A hosted sandbox sleeps. A gateway that must hear calls meanwhile needs a `wakes` route and `api.sleep`.

## Recording a version

Needed when a member of the two API objects, a runtime export, a UI kit name or the manifest schema changes.

1. Raise `extensionApiVersion` in [src/version.ts](src/version.ts), a minor for an addition.
2. In [src/surface.json](src/surface.json), match `version` and date each new member with it.
3. Run `pnpm --filter @intentic/web test src/extension-host/tests/surface-guard.test.ts`. It names what is missing.
4. Update the current version on the docs site: `host.astro` and `manifest.astro` in `_site/site/src/pages/docs/build`.

## Key files

- [src/api.ts](src/api.ts): the editor half.
- [src/server.ts](src/server.ts): the backend half.
- [src/runtime.ts](src/runtime.ts): building and activating a backend, and what a declared process gets.
- [src/testing.ts](src/testing.ts): `fakeExtensionApi`, for testing a backend.
- [src/version.ts](src/version.ts): the version and what each one added.
- [src/surface.json](src/surface.json): when each public member arrived.

```sh
pnpm --filter @intentic/extension-api test
```
