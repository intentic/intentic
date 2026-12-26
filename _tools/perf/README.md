# perf

Performance checks that count work instead of timing it, and two timed labs for a phone and a long chat.

| Command | Measures |
| --- | --- |
| `perf:instr` | CPU instructions of hot code, under Valgrind |
| `perf:browser` | renders, layouts and DOM changes per interaction in the demo |
| `perf:mobile` | load and input delay on a slowed phone; with `--app` every view the Android app opens, with `--rail` every section of the desktop's icon rail |
| `perf:chat` | a very long conversation |

## Rules

- Only a budget fails a run (`*-budgets.ts`). Set a budget for a property you would defend, well above today's reading.
- Other counts are compared to `baselines/` and reported. They never fail.
- Baselines are recorded only by the `perf-record.yml` workflow. Commit its patch with the change that caused it.
- The labs never fail anything. Compare two builds on the same machine in one sitting, with `--dist` and `--runs`.
- A new instruction scenario must throw if its result is wrong.
- Valgrind needs Linux.

## Commands

```sh
pnpm perf:instr      # --only <name>, --runs 3
pnpm perf:browser
pnpm perf:mobile     # --app, --rail, --only, --runs, --cpu, --rows, --latency, --settle, --crowded, --replay, --profile, --dist
pnpm perf:chat       # --rows, --phone, --stream-ms, --profile, --dist
gh workflow run perf-record.yml -f track=browser   # instr, browser or both
```

## Key files

- [src/baseline.ts](src/baseline.ts): judges budgets and reports differences.
- [src/browser/browser-budgets.ts](src/browser/browser-budgets.ts): the browser budgets.
- [src/browser/scenarios.ts](src/browser/scenarios.ts): the counted interactions.
- [src/instr/scenarios](src/instr/scenarios): one file per instruction scenario.
- [src/mobile/mobile-scenarios.ts](src/mobile/mobile-scenarios.ts): the phone lab.
- [src/mobile/app-views.ts](src/mobile/app-views.ts): the views the Android app opens, each timed from the app's ask.
- [src/mobile/rail-views.ts](src/mobile/rail-views.ts): the rail's sections, each timed from its first press.
- [src/mobile/crowd.ts](src/mobile/crowd.ts): the long lists `--crowded` gives them.
- [src/chat/chat-scenarios.ts](src/chat/chat-scenarios.ts): the chat lab.
