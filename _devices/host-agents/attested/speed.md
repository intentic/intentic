# Host-agent storage, roster, harness lookup, turn tracking and browser origins

## What it costs

On 2027-01-02, Bun 1.5.0 on Linux x86-64, Intel Core Ultra 9 275HX, ran all twelve package operation tests against `f5dc9ed3156b` and the current code.

```sh
pnpm perf:ops --base f5dc9ed3156b --only host-agents-store-load,host-agents-store-save,host-agents-roster-batch,host-agents-folder-index,host-agents-wsl-probe,host-agents-harness-lookup,host-agents-bun-program,host-agents-path-lookup,host-agents-asks-calls,host-agents-card-progress,host-agents-browser-url,host-agents-run-settle
```

| Operation | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `host-agents-store-load`, `TranscriptRowSchema.safeParse` calls | 10,001 | 101 | 101 |
| `host-agents-store-save`, `writeFile` and `mkdir` calls | 160 | 3 | 3 |
| `host-agents-roster-batch`, `AgentSummary` cards emitted in roster broadcasts | 20,000 | 200 | 200 |
| `host-agents-folder-index`, `record.folder` scans | 201,000 | 0 | 0 |
| `host-agents-wsl-probe`, WSL shell probe round-trips | 13 | 1 | 1 |
| `host-agents-harness-lookup`, `host.which`, `host.exists` and `host.home` calls | 41 | 20 | 20 |
| `host-agents-bun-program`, `readdir` calls on the Bun folder | 100 | 0 | 0 |
| `host-agents-path-lookup`, filesystem existence checks | 1,678 | 878 | 878 |
| `host-agents-asks-calls`, retained completed call entries and `Object.keys` scans | 1,002 | 0 | 0 |
| `host-agents-card-progress`, `todo.status` and `parked.kind` reads | 64,400 | 22,200 | 22,200 |
| `host-agents-browser-url`, paired sandbox URL re-reads during address checks | 5,040 | 0 | 0 |
| `host-agents-run-settle`, full-transcript array `structuredClone` calls on settle and `interruptAll` | 5 | 0 | 0 |

`host-agents-store-load` boots over 100 conversations across 5 folders (100 rows each, 10,001 rows total including one unknown-shape row, plus one corrupt record with non-array `rows`), lists one folder, marks one unopened conversation seen, and opens one transcript twice. Startup still reads and JSON-parses every `.json` file and validates header fields and `Array.isArray(rows)`. The remaining 101 `TranscriptRowSchema.safeParse` calls are the single opened conversation; re-reading its transcript hits the WeakMap cache.

`host-agents-store-save` runs two bursts of 40 concurrent `save` calls (cold directory, then warm directory) on a 200-row conversation, then checks final disk content, a concurrent `remove`, and recovery after directory removal. The three remaining calls are one `mkdir` and one staged `writeFile` per burst.

`host-agents-roster-batch` archives, unarchives, and disables auto-approve on 100 conversations in one folder (out of 400 across 4 folders) with a subscribed window. Each batch now emits one roster frame instead of one per conversation; the 200 remaining cards are the two non-empty final frames (unarchive and auto-approve).

`host-agents-folder-index` loads 1,000 conversations across 5 folders (20 active and 180 archived per folder), runs 100 `cardsOf` calls and 100 unsubscribed `broadcast` calls, and checks bucket updates after archiving one record. `HostState` still sorts the 20 matching active records per `cardsOf` call.

`host-agents-wsl-probe` runs `providers.list` across all 7 `HARNESSES` on a WSL-style host where Claude is fetched, Codex and Grok are on PATH, and Gemini is fetchable. One batch `probe` replaces 13 individual `which` and `exists` shell invocations.

`host-agents-harness-lookup` runs `providers.list` on a native-style host with no `probe` hook (7 harnesses, none installed), `harnessState` on a fetched script adapter without Node or Bun, `accounts.start` on a ready harness, and a default-agent turn across 7 harnesses where the first is ready. The 20 remaining calls are the distinct executable, marker, and home checks needed once per workflow.

`host-agents-bun-program` resolves the pinned standalone Bun binary 100 times when installed, then removes it and verifies fallback to an older fetched version. The happy path does one `existsSync` per call and zero `readdir` calls.

`host-agents-path-lookup` searches a 40-entry Windows `PATH` containing 20 duplicate directories for 10 missing binaries and one `.cmd` binary in the last unique directory. The 878 remaining checks are the 20 unique directories across four Windows extensions (stopping on `.cmd` for the found binary).

`host-agents-asks-calls` replays 500 tool calls (each opened, updated, and completed with a 1 KiB payload) followed by a pending `switch_mode` plan update and `askPermission`. Completed calls are removed from the map on completion, and object presence checks stop on the first own key without calling `Object.keys`.

`host-agents-card-progress` builds 200 live `AgentSummary` cards for a turn with 100 todos (the `in_progress` item last) and 10 parked permission cards. Remaining reads are one pass over the 100 todos (`progressSummary`), one pass over the 10 parked cards (`attentionOf`), and the first parked permission lookup (`permissionAskOf`).

`host-agents-browser-url` checks 500 target URLs and rejects one paired sandbox URL across 10 paired sandboxes. `createSandboxLinks` caches sandbox origins whenever `follow` updates the list; `addressOf` still parses each target URL once.

`host-agents-run-settle` settles 4 completed turns and interrupts 1 live turn through `createHostAgents`, then checks late-attach isolation on `createRun`. Settling and `interruptAll` run after `run.finish`, so rows no longer pass through `structuredClone`; `TranscriptFold` still clones individual appended row objects and `attach` still clones `fold.rows` once per viewer.

## What was tried

- **Lazy row validation vs separate row files** (kept lazy validation). Splitting transcripts into sidecar files under `conversations/` would break the one-file-per-conversation layout checked by `filing.integration.test.ts`. Deferring `TranscriptRowSchema.safeParse` until `rowsOf` is called keeps the exact on-disk format while cutting startup row parsing from 10,001 to 0 before any transcript opens.
- **Per-id save coalescing** (kept). Writing each concurrent save to its own staging file and unlinking superseded ones did 160 `writeFile` and `mkdir` calls for two 40-save bursts. Yielding one microtask and draining one serialized lane per conversation drops that to 3 while preserving `remove` and `saveNow` ordering.
- **Per-folder active/archived index and batched broadcasts** (kept). Scanning `records.values()` on every `cardsOf` and broadcasting inside each loop iteration of `archive`, `unarchive`, and `autoApprove` was O(N^2) in folder size. Separate active and archived folder sets plus one broadcast per batch cut both scans and emitted cards by two orders of magnitude. Caching rendered idle cards in a `WeakMap` was skipped to avoid aliasing mutable `AgentSummary` objects returned to callers.
- **Scoped probe memoization and WSL batch probing** (kept). Caching `which` across requests would miss tools installed in a terminal while the app stays open; scoping memoization to a single lookup pass and adding an optional batch `probe` hook preserves fresh detection while cutting WSL round-trips from 13 to 1 and native probes from 41 to 20. Reading entire `PATH` directories with `readdirSync` was rejected because scanning `/usr/bin` or `System32` is heavier than checking a few candidates directly.
- **Dropping completed calls in `noteCall` and single-pass `cardOf`/`progressSummary`** (kept). Retaining completed calls kept tool outputs alive for the whole turn; deleting on `completed`/`failed` keeps only in-flight calls while preserving pending plan updates. Combining `activityOf` and `checklistOf` into `progressSummary` and replacing three `waitsOn` array spreads with one loop cuts field reads by 65.5%.
- **Removing redundant `structuredClone` on settled runs** (kept). `run.finish` freezes `TranscriptFold` before `settledRecord` and `interruptAll` read `run.rows()`, so cloning the full row array again was redundant; `attach` still clones `fold.rows` so viewers cannot mutate fold state.

## Not looked at

- CPU instruction counts (`perf:instr`), real wall-clock timings, GC pressure, and disk latency on Windows or macOS.
- Real `wsl.exe` process startup and 9P filesystem latency on Windows hosts (`host-agents-wsl-probe` models shell round-trips with a fake `PlaceHost`; `parseWslProbe` is unit-tested separately).
- Startup `readFile` and `JSON.parse` throughput for multi-hundred-megabyte conversation histories, and JSON serialization speed during `save`.
- Changed units without dedicated operation counts: `src/place.ts#tailCollector`, `src/place.ts#collect`, `src/place.ts#parseWslProbe`, `src/place.ts#wslPlace`, `src/run.ts#createRun`, `src/progress.ts#progressAfter`, `src/progress.ts#checklistOf`, `src/browser/consent.ts#Consent`, `src/browser/tools.ts#addressOf`, `src/browser/tools.ts#BROWSER_TOOLS`, `src/browser/sandbox-tools.ts#askAccess`, `src/procedures/agent.ts#runAfter`, `src/sign-in.ts#createSignIns`, `src/turns.ts#follow`, and `src/turns.ts#beginTurn`.
- Unchanged paths in `connection.ts`, `turn.ts`, `harness-facts.ts`, `posture.ts`, and the remaining `browser/` IPC tools.
- No `security/reviewed` claim is made here.
