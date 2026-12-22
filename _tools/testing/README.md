# testing

The test support every package's suites share: the `suites` runner behind each `test` script, fakes for Fly and Stripe, and helpers `bun test` lacks.

```mermaid
flowchart LR
    script["a package's<br/>pnpm test"] --> suites["suites bin"]
    suites --> unit["bun test<br/>unit files"]
    suites --> slow["bun test<br/>*.integration · *.e2e"]
    unit --> testing(["@intentic/testing"])
    slow --> testing
    testing --> fakes["Fly · Stripe<br/>HTTP fakes"]
    testing --> helpers["unstubbed · e2eTier · requires<br/>waitFor · jsdom · .vue"]
```

- `suites` runs two `bun test` passes because the two kinds need different budgets: unit files get a short hang-detector timeout, `*.integration.test.*` and `*.e2e.test.*` files get room for real work. Positional arguments filter by path; `--unit` runs the unit pass alone (CI's Windows lane); `SUITES_JUNIT_DIR` adds JUnit reports, creating the directory when needed. Reports name the package and tier, so concurrent packages can share a directory. The verify scripts read each failing test from them; CI retains them for the core and platform verify groups, including failed runs. A `*.eval.test.*` file spends real model allowance and is in neither pass: only `suites --manual <filter>` runs it, and naming one without `--manual` is refused.
- Each bun run gets a throwaway home (`HOME` and `USERPROFILE`), since bun fixes `os.homedir()` as it starts and a test writing under `~` would otherwise write the real one. Only `~/.cache` is shared, through a link to the real one: a directory junction on Windows, which needs no administrator or Developer Mode as a symbolic link does there. The link is removed before the home, so the cleanup never reaches into the real cache (`src/throwaway-home.ts`).
- Each `suites` run also gets a temp directory of its own (`TMPDIR`, `TMP` and `TEMP`: `st` and six characters under the machine's, short because sockets are bound inside), which holds the throwaway home and every fixture a test makes with `mkdtemp`, and goes with the run however it ends, a stopping signal included. What a run killed outright leaves, a later run removes once the owning process is gone and an hour has passed. A directory something is still mounted under is left alone (`src/run-tmp.ts`). A test that keeps a download between runs puts it under `~/.cache`.
- No run discovers a test under build output: `node_modules`, `dist`, `deploy`, `.cache`, `.turbo`, `out-tsc`, the package bunfig's own `pathIgnorePatterns`, and every directory git ignores under the package. `suites` passes the whole list on every run, because a `--path-ignore-patterns` on bun's command line replaces bunfig's list instead of adding to it.
- Every bun process a `suites` run starts is held under a memory ceiling, 6 GiB unless `TEST_MEMORY_CEILING_MB` says otherwise (`_tools/scripts/lib/memory-ceiling.mjs`). A process past it is a suite keeping memory it never releases: the run is killed there and says so, instead of swapping a shared machine to a halt. Stopping `suites` stops its bun workers too, though they sit in process groups of their own.
- Each run ends with the most its largest bun process held against that ceiling, and the whole tree's peak beside it when the run fanned out: the ceiling is per process, the machine feels the sum. Off a terminal `suites` also reads bun's output, so a run that fails with no failing test says why (a signal, an error thrown outside any test with its file and place, a crash before the summary), and an `(unnamed)` failure that is a timed-out hook names its file's `beforeAll`/`afterAll` lines (`_tools/scripts/lib/bun-progress.mjs`).
- Before it runs, `suites` rebuilds the dist of any package it reads that is older than its changed source (`_tools/scripts/build/dist-staleness.mjs`, `dist-rebuild.mjs`), and says so in one line: such a dist fails imports and type checks in ways that read as the code's fault. It then brings pnpm's installed copies of those packages to their source (`_tools/scripts/build/injected-copies.mjs`), since the tests import each one through its copy's `src`, which no edit refreshes, and says so when it changed one. `INTENTIC_DIST_REBUILD=0` keeps both to a report. Why the copies exist and what else refreshes them is in [the scripts README](../scripts/README.md#installed-copies-of-the-workspace-packages).
- How many bun workers a run starts is decided as it starts. A `TEST_WORKERS` the caller sets wins. On a CI host with a test memory pool (`TEST_SLOTS_DIR`, `TEST_SLOTS`: `_tools/scripts/lib/test-memory-pool.mjs`) the run asks for a worker per 20 files, at most `TEST_WORKERS_MAX` (6), and starts the workers the slots it got pay for, one at least; a package whose workers are heavy says so in its `test` script, `suites --worker-gib=3` for the web. A run that wants three workers or more and gets less than half of them waits up to `TEST_SLOTS_WAIT` seconds for room, because bun fixes its worker count when it starts. Anywhere else a lone run sizes itself to the free memory.
- On CI (`CI=true`) `suites` reads Bun's output as it passes through (`_tools/scripts/lib/bun-progress.mjs`). Once Bun prints its summary, a process that stays open past the per-test timeout and grace period is killed and the run keeps its reported verdict. Before the summary, the watchdog fails a run that stays silent for ten minutes or three per-test timeouts, whichever is longer. It lists any files whose headings never appeared. Jobs with longer setup or buffered output can adjust the ten-minute floor through `SUITES_SILENCE_MS`. The tests' own deadlines still apply. Locally Bun keeps the terminal.
- Each package's `bunfig.toml` preloads `src/bun-preload.ts`. It sets no per-test budget, because Bun 1.4 fixes each test's timeout from the run's `--timeout` as the test is defined and gives a preload no hook per file. A file run with plain `bun test` therefore gets Bun's 5 s per test: pass `--timeout=20000` (120000 for an integration file), or run it through the package's `test` script, which is `suites`.
- The same preload takes `url.*.insteadOf` rewrites out of the git config an agent's shell carries in its environment (`src/git-env.ts`): there they point github.com and gitlab.com at the sandbox's credential proxy, so a remote a test wrote read back as the proxy's address. The commit identity in that config stays.
- `.vue` files load through `src/bun-vue.ts`, which keeps each compiled component in `~/.cache/intentic-vue-sfc` (`VUE_SFC_CACHE_DIR` moves it), keyed by the compiler's version and the file's path and bytes. `--isolate` gives every test file a fresh module registry, so without it every component was compiled again for every file that imports it: 980 compiles of 119 components across 40 web files.
- With jsdom 30, spy on document methods through `Document.prototype`: Bun's `jest.spyOn(document, …)` does not install the spy on the document's proxy. The DOM helper keeps the runtime's timers and fetch APIs, and bridges its abort signals into jsdom.
- `unstubbed` stands in for a wide interface: any member the test did not provide throws when called, naming its full path.
- `e2eTier` gates a costly suite behind an opt-in switch plus its credentials. With the switch on and a secret missing it skips and names the secret, so a nightly run with partial credentials still passes.
- `requires(condition, why)` (`@intentic/testing/requires`) is for a test that needs something of the machine: a binary, a kernel setting, a built `dist`. Locally it stands down with the missing thing in its title, and `suites` counts what stood down once the run ends. On CI (`CI` set) it registers a failing test naming the requirement instead, because CI provides the condition on purpose and a skip there is a test that stopped running unseen. Use it with `test.skipIf(!needs.runs)(needs.title("…"), …)`. A requirement CI goes without on purpose (a tool the ci-base image does not carry, a privilege its containers lack) passes `{ absentOnCi: "<why>" }`, and stands down there too, titled and counted, rather than failing. A requirement that only one CI job provides (a privileged container, a browser) names that job's lane, `{ lane: "machine" }`: the job sets `INTENTIC_CI_LANE` to it and runs the file, and there a missing requirement fails as anywhere on CI, while every other CI job stands the test down, titled with the lane. The workflow-policy check (`_tools/checks/workflow-policy.mjs`) refuses a lane no job sets while naming the file.
- The fakes hold state and refuse what the real service refuses: `fly-fake` models exactly the Fly Machines calls the platform makes, `stripe-fake` runs a Stripe server that signs its webhooks.
- Consumed from source as a devDependency; nothing here ships.

## Key files

- [bin/suites.mjs](bin/suites.mjs) — the two-pass test runner every package's `test` script calls.
- [src/index.ts](src/index.ts) — `unstubbed`, the self-naming stand-in.
- [src/e2e.ts](src/e2e.ts) — `e2eTier`: whether a gated suite runs, and what it is missing.
- [src/requires.ts](src/requires.ts) — `requires`: a machine condition that stands a test down locally and fails it on CI.
- [src/bun.ts](src/bun.ts) — `waitFor` on the real clock, async timer advance, env and global stubs that restore.
- [src/fly-fake.ts](src/fly-fake.ts) — the stateful Fly Machines API over `fetch`.

## Commands

```sh
pnpm --filter @intentic/testing test
pnpm --filter <package> test <path filter>   # only the files whose path matches
```
