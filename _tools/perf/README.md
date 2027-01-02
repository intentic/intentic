# perf

Performance checks that count work instead of timing it, the cost of a whole sandbox, and timed labs for a phone, a long chat, and an agent's eyes and pointer.

| Command | Measures |
| --- | --- |
| `perf:instr` | CPU instructions of hot code, under Valgrind |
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
- An instruction scenario checks its result, returns JSON, and names measured production units in `covers`. With `--base <ref>` the old revision needs it too.
- `perf:pointer` and `perf:screen --on here` cover the real screen with a window of their own, and the first moves the pointer.
- Valgrind needs Linux, `perf:sandbox` Docker and an idle machine.

## Commands

```sh
pnpm perf:instr      # --only <name>, --runs 3
pnpm perf:instr --base <ref> --only <name>   # identical results, before/after counts; not with --runs or --update
pnpm perf:browser
pnpm perf:sandbox    # --image <ref>, --checkout, --parts none, --only <name>, --json <file>
pnpm perf:mobile     # --app, --rail, --only, --runs, --cpu, --rows, --latency, --settle, --crowded, --replay, --profile, --dist
pnpm perf:chat       # --rows, --phone, --stream-ms, --profile, --dist
pnpm perf:screen     # --on sway|x11|here, --screens 3840x2160@2, --runs, --only, --json <file>, --against <file>
pnpm perf:screen-history   # --sway <program>, --ic <program>, --screens, --seconds, --flashes
pnpm perf:pointer    # --only, --runs, --person, --json <file>, --before <file>, --hands "<ic> os hands"
gh workflow run perf-record.yml -f track=browser   # instr, browser, sandbox or all
```

## Key files

- [src/baseline.ts](src/baseline.ts): judges budgets and reports differences.
- [src/instr/instr-budgets.ts](src/instr/instr-budgets.ts): the instruction budgets.
- [src/instr/scenarios](src/instr/scenarios): one file per instruction scenario.
- [src/browser/scenarios.ts](src/browser/scenarios.ts): the counted interactions.
- [src/sandbox/sandbox-scenarios.ts](src/sandbox/sandbox-scenarios.ts): how each sandbox cost is read.
- [src/os/screen/operations.ts](src/os/screen/operations.ts): each way an agent sees a screen.
- [src/os/pointer/scenarios.ts](src/os/pointer/scenarios.ts): each thing a pointer does, and when it counts as done.
