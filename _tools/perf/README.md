# perf

Performance checks that count work instead of timing it, the cost of a whole sandbox, and timed labs for a phone, a long chat and an agent's pointer.

| Command | Measures |
| --- | --- |
| `perf:instr` | CPU instructions of hot code, under Valgrind |
| `perf:browser` | renders, layouts and DOM changes per interaction in the demo |
| `perf:sandbox` | a whole sandbox: memory, CPU per GB downloaded, longest pause on a slow disk, time from a dead daemon to ready |
| `perf:mobile` | load and input delay on a slowed phone; with `--app` every view the Android app opens, with `--rail` every section of the desktop's icon rail |
| `perf:chat` | a very long conversation |
| `perf:pointer` | an agent's mouse and touch on the desktop it runs on: time and misses of each click, drag, scroll and gesture |

## Rules

- Only a budget fails a run (`*-budgets.ts`). Set a budget for a property you would defend, well above today's reading.
- A budget nobody meets yet has `unmet`: how bad it may be until then, and why. The first run that meets it fails until you remove `unmet`.
- Other counts are compared to `baselines/` and reported. They never fail.
- Baselines are recorded only by the `perf-record.yml` workflow. Commit its patch with the change that caused it.
- The labs never fail anything. Compare two builds on the same machine in one sitting, with `--dist` and `--runs`.
- An instruction scenario checks its result, returns JSON, and names measured production units in `covers`.
- `--base <ref>` compares identical results and instruction counts against a temporary build of an old revision. The old revision needs the scenario; the working tree and baselines stay untouched.
- `perf:pointer` covers the screens with a window of its own and moves the real pointer. Run it on Intentic OS, in a headless sway or under Xvfb, before and after on the same machine.
- Valgrind needs Linux. `perf:sandbox` needs Docker, and its times are only as steady as the machine is idle.

## Commands

```sh
pnpm perf:instr      # --only <name>, --runs 3
pnpm perf:instr --base <ref> --only <name>   # identical results, before/after counts; not with --runs or --update
pnpm perf:browser
pnpm perf:sandbox    # --image <ref>, --checkout, --parts none, --only <name>, --json <file>
pnpm perf:mobile     # --app, --rail, --only, --runs, --cpu, --rows, --latency, --settle, --crowded, --replay, --profile, --dist
pnpm perf:chat       # --rows, --phone, --stream-ms, --profile, --dist
pnpm perf:pointer    # --only, --runs, --person, --json <file>, --before <file>, --hands "<ic> os hands"
gh workflow run perf-record.yml -f track=browser   # instr, browser, sandbox or all
```

## Key files

- [src/baseline.ts](src/baseline.ts): judges budgets and reports differences.
- [src/instr/instr-budgets.ts](src/instr/instr-budgets.ts): the instruction budgets.
- [src/instr/scenarios](src/instr/scenarios): one file per instruction scenario.
- [src/browser/scenarios.ts](src/browser/scenarios.ts): the counted interactions.
- [src/sandbox/sandbox-scenarios.ts](src/sandbox/sandbox-scenarios.ts): how each sandbox cost is read.
- [src/mobile/mobile-scenarios.ts](src/mobile/mobile-scenarios.ts): the phone lab.
- [src/os/pointer/scenarios.ts](src/os/pointer/scenarios.ts): each thing a pointer does, and when it counts as done.
