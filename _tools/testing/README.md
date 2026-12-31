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
- A failed run off a terminal ends with whether each failing test also fails where your work forked from main. It is read from the sandbox's record of test runs, or found out there and then when that takes seconds. `SUITES_BASE=0` turns it off.
- `suites` rebuilds a stale `dist` before testing. `INTENTIC_DIST_REBUILD=0` only reports it. See [how packages see each other](../scripts/README.md#how-packages-see-each-other).

## What the tests are worth

`pnpm tests:worth`, run from the repository root, measures which tests fail when the code is wrong.

- `pnpm tests:worth <path>` breaks the code there in small ways and lists which tests notice, which notice only what others do, and what nobody notices.
- `--changed` asks only about the lines you changed.
- `--against` lists what the tests you changed or deleted noticed and nothing does now. Run it after every test cleanup.
- `--history` says what past failures were: real faults, false alarms or flaky tests, here and in CI on main.

Its list is where to look, not what to delete: small breaks cannot imitate a race, a hang or an ignored limit. Before a test goes, make the mistake it guards against by hand and see another test fail. Tests of access, money or data are never listed. Broken code runs sealed off (`bwrap`), so tests needing a network are not measured. Reports go to `.intentic/records/test-worth/`.

## Key files

- [bin/suites.mjs](bin/suites.mjs): the runner.
- [src/suites/base-verdict.ts](src/suites/base-verdict.ts): what a failed run says of the base commit.
- [src/worth/cli.ts](src/worth/cli.ts): `tests:worth`; [faults.ts](src/worth/faults.ts) lists the ways code is broken.
- [src/index.ts](src/index.ts): `unstubbed`, a fake that names what you forgot.
- [src/requires.ts](src/requires.ts): machine requirements.
- [src/e2e.ts](src/e2e.ts): gated suites.
- [src/bun.ts](src/bun.ts): `waitFor`, timers, env stubs.
- [src/sandbox-box/box.ts](src/sandbox-box/box.ts): a throwaway sandbox to break and to measure, on any Docker engine.
- [src/fly-fake.ts](src/fly-fake.ts): a fake Fly Machines API.

## Commands

```sh
pnpm --filter <package> test <path filter>
```
