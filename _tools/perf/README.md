# perf

Performance checks that count work instead of timing it, the cost of a whole sandbox, and timed labs for a phone, a long chat, and an agent's eyes and pointer.

| Command | Measures |
| --- | --- |
| `perf:instr` | CPU instructions of hot code, under Valgrind |
| `perf:ops` | Package tests that count operations or allocations against a limit |
| `perf:browser` | renders, layouts and DOM changes per interaction in the demo |
| `perf:sandbox` | a whole sandbox: memory, CPU per GB downloaded, longest pause on a slow disk, time from a dead daemon to ready |
| `perf:mobile` | load and input delay on a slowed phone; with `--app` every view the Android app opens, with `--rail` every section of the desktop's icon rail |
| `perf:chat` | a very long conversation |
| `perf:screen` | an agent's looks, answers to actions and waits: time, size, tokens, failures |
| `perf:screen-history` | what keeping the last five minutes of a screen costs, and whether an error in them is found |
| `perf:pointer` | an agent's mouse and touch: time and misses of each click, drag, scroll and gesture |

## Rules

- Only a budget fails a run (`*-budgets.ts`). Set one for a property you would defend, well above today's reading.
- A budget nobody meets yet has `unmet`: how bad it may be until then, and why. The first run that meets it fails until you remove `unmet`.
- Other counts are compared to `baselines/` and only reported. The `perf-record.yml` workflow records them; commit its patch with the change that caused it.
- The labs never fail anything. Compare two builds on the same machine in one sitting, with `--dist` and `--runs`.
- An instruction scenario checks its result, returns JSON, and names measured production units in `covers`. With `--base <ref>` the compiled probe, fixtures and scenarios from this checkout run against both revisions. The archived revision builds its own production packages from its lockfile. A scenario can be newer than the optimization.
- `perf:pointer` and `perf:screen --on here` cover the real screen with a window of their own, and the first moves the pointer.
- Valgrind needs Linux, `perf:sandbox` Docker and an idle machine.

## Commands

```sh
pnpm perf:instr      # --only <name>, --runs 3
pnpm perf:instr --base <ref> --only <name>   # identical results, before/after counts; not with --runs or --update
pnpm perf:ops        # --only <name>, or a comma-separated list
pnpm perf:ops --base 754e760860^ --only android-tree,android-picture
pnpm perf:browser
pnpm perf:sandbox    # --image <ref>, --checkout, --parts none, --only <name>, --json <file>
pnpm perf:mobile     # --app, --rail, --only, --runs, --cpu, --rows, --latency, --settle, --crowded, --replay, --profile, --dist
pnpm perf:chat       # --rows, --phone, --stream-ms, --profile, --dist
pnpm perf:screen     # --on sway|x11|here, --screens 3840x2160@2, --runs, --only, --json <file>, --against <file>
pnpm perf:screen-history   # --sway <program>, --ic <program>, --screens, --seconds, --flashes
pnpm perf:pointer    # --only, --runs, --person, --json <file>, --before <file>, --hands "<ic> os hands"
gh workflow run perf-record.yml -f track=browser   # instr, browser, sandbox or all
```

## Operation counts

Use an operation budget when a regression means another file read, browser call, tree traversal or allocation. Choose a large input from the production path. Check both the answer and how much work it took. Keep the limit in the package test so the ordinary suite catches regressions.

Add one [operation](operations) per JSON file. Its filename without the extension names the measurement. See [machine-engine](operations/machine-engine.json) and [its test](../../_devices/machine/src/engine-env.perf.integration.test.ts). Give `what`, `metric`, a nonnegative integer `max`, the repository path of the `test`, and the exact production units in `covers`. Put any additional files the test depends on in `fixtures`. Changing the test, budget, runner or a listed file reopens the claim.

The runner sets `INTENTIC_PERF_PROBE` to `base` or `current`. In either case check the result, then print exactly one line of the form `PERF <name> <integer> <checked result>` instead of asserting the limit locally. Return the same result string on each revision. Include enough detail to catch wrong answers and keep timings, random IDs and secrets out. The runner checks the current limit, even without `--base`, and rejects a missing, repeated or malformed reading.

| Test path inside the package | Runner |
| --- | --- |
| `*.test.ts` | Bun with the package preload |
| `<module>/src/test/kotlin/<package>/<Class>Test.kt` | Android's Gradle script, debug JVM test class |
| `tests/<name>.rs` | Cargo release integration test with a locked dependency graph |

For `--base`, the runner extracts the named package at that revision and copies the current test into it. Other files in that package come from the old revision. External Bun dependencies and the test preload come from the current install. Android and Cargo tests must build from the extracted package. Compare only trusted revisions and use the same dependencies and fixture inputs for both runs. These are counts on the test host. Describe separately what happens on a phone or a real browser.

## Key files

- [src/baseline.ts](src/baseline.ts): judges budgets and reports differences.
- [src/instr/instr-budgets.ts](src/instr/instr-budgets.ts): the instruction budgets.
- [src/instr/scenarios](src/instr/scenarios): one file per instruction scenario.
- [src/browser/scenarios.ts](src/browser/scenarios.ts): the counted interactions.
- [src/sandbox/sandbox-scenarios.ts](src/sandbox/sandbox-scenarios.ts): how each sandbox cost is read.
- [src/os/screen/operations.ts](src/os/screen/operations.ts): each way an agent sees a screen.
- [src/os/pointer/scenarios.ts](src/os/pointer/scenarios.ts): each thing a pointer does, and when it counts as done.
