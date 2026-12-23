# testing

Test support every package shares: the `suites` runner behind each `test` script, fakes for Fly and Stripe, and helpers `bun test` lacks.

`suites` runs unit files with a short timeout, then `*.integration.test.*` and `*.e2e.test.*` with a long one. A path argument filters files.

## Rules

- Run a package's tests with its `test` script. Plain `bun test` gives each test only 5 seconds.
- Each run gets a throwaway home and temp directory, so tests cannot write to your real `~`.
- A test process is killed above 6 GiB (`TEST_MEMORY_CEILING_MB`).
- A test that needs something from the machine uses `requires`: it skips locally and fails on CI.
- A costly suite uses `e2eTier`: it runs only when switched on with its credentials.
- With jsdom, spy on document methods through `Document.prototype`.
- `suites` rebuilds a stale `dist` before testing. `INTENTIC_DIST_REBUILD=0` only reports it. See [how packages see each other](../scripts/README.md#how-packages-see-each-other).

## Key files

- [bin/suites.mjs](bin/suites.mjs): the runner.
- [src/index.ts](src/index.ts): `unstubbed`, a fake that names what you forgot.
- [src/requires.ts](src/requires.ts): machine requirements.
- [src/e2e.ts](src/e2e.ts): gated suites.
- [src/bun.ts](src/bun.ts): `waitFor`, timers, env stubs.
- [src/fly-fake.ts](src/fly-fake.ts): a fake Fly Machines API.

## Commands

```sh
pnpm --filter <package> test <path filter>
```
