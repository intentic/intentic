# Speed of machine

## What it costs

Bun 1.5.0 on Linux x86-64, Intel Core Ultra 9 275HX, ran all fifteen package operation tests on 2027-01-02. The earlier `machine-engine` and `machine-selection` operations were measured against `91012a559c28` (the parent of `690ed1bea3`); the thirteen newer operations were measured against `c765d912978d` and the current code, producing identical checked results on both revisions.

```sh
pnpm perf:ops --base 91012a559c28 --only machine-engine,machine-selection
pnpm perf:ops --base c765d912978d --only machine-config-poll,machine-policy-places,machine-protected-fence,machine-file-search,machine-android-ui,machine-audit-logs,machine-windows-apps,machine-running-apps,machine-linux-apps,machine-stacks-merge,machine-project-listing,machine-listing-record,machine-file-decode
pnpm perf:ops --only machine-engine,machine-selection,machine-config-poll,machine-policy-places,machine-protected-fence,machine-file-search,machine-android-ui,machine-audit-logs,machine-windows-apps,machine-running-apps,machine-linux-apps,machine-stacks-merge,machine-project-listing,machine-listing-record,machine-file-decode
```

| Operation | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `machine-engine`, file reads by `readActiveEngine` over 720 polls | 720 | 1 | 1 |
| `machine-selection`, reads of the change path by `selectChanges` | 50,000,000 | 35,000 | 35,000 |
| `machine-config-poll`, `fs/promises.readFile` calls across 720 polls of `device.json`, `sync.json` and `machine.json` | 2,160 | 3 | 3 |
| `machine-policy-places`, `fs/promises.realpath` calls resolving all 52 protected places | 200 | 33 | 33 |
| `machine-protected-fence`, `path.relative` calls across 2,500 Linux fence checks and 1,500 Windows `protectedAt` checks | 152,000 | 0 | 0 |
| `machine-file-search`, `String.prototype.normalize` calls plus `placesIn` `realpath` calls | 6,130 | 27 | 27 |
| `machine-android-ui`, `matchAll`/`replace` calls plus `node.text` reads on an 822-node nested UI dump | 23,115 | 1,076 | 1,076 |
| `machine-audit-logs`, `JSON.parse` calls filtering a 10,000-line `audit.jsonl` tail | 20,000 | 67 | 67 |
| `machine-windows-apps`, entry and winget row property reads matching 300 shortcuts × 500 entries × 400 rows | 373,406 | 3,000 | 3,000 |
| `machine-running-apps`, `running.paths` iterations plus `fs/promises.access` calls across 300 apps and 400 running paths | 120,062 | 422 | 422 |
| `machine-linux-apps`, `fs/promises.stat` plus `fs/promises.access` calls discovering 100 desktop apps and 40 theme icons | 7,240 | 49 | 49 |
| `machine-stacks-merge`, `row.project` property reads merging 200 compose projects across 1,000 containers | 201,000 | 1,000 | 1,000 |
| `machine-project-listing`, `String.prototype.split` plus `RegExp.prototype.test` calls on a 5,000-file project | 22,000 | 3,000 | 3,000 |
| `machine-listing-record`, `Object.entries`, `Object.keys`, `Array.prototype.map` and `String.prototype.split` calls on a 10,000-entry cache and 400-file walk | 477 | 0 | 0 |
| `machine-file-decode`, target `fs/promises.stat` plus newline `String.prototype.split` calls on 15,000-line LF and CRLF files | 15 | 5 | 5 |

`machine-engine` replays one hour of five-second polls on a real temporary engine file without waiting between calls, then checks atomic replacement with identical length and modification time and removal (outside the count).

`machine-selection` selects a 5,000-change listing by 5,000 file names in reverse order; a getter counts `change.path` reads (7 per change on two-separator paths).

`machine-config-poll` replays one hour (720 five-second ticks) of `readDeviceConfig`, `readState` and `readMachineConfig` against real temporary config files, then verifies immediate detection of atomic replacements with identical byte length and mtime and fallback to empty defaults after removal. One `stat(..., { bigint: true })` per poll remains to notice external writes.

`machine-policy-places` builds a `fenceOf` on a temporary home containing `.ssh` symlinked to another folder, `.config/gcloud`, `.intentic/machine` and absent Windows/macOS subtrees (`AppData`, `Library`, `.var`, `snap`), checking that both the named path and the symlink target remain protected. The 33 remaining `realpath` calls are the root, the agent runs dir, home, and the unique top-level/existing-parent prefixes.

`machine-protected-fence` runs 2,000 checks on a home fence, 500 on a narrowed `~/projects` fence, and 1,500 Windows `protectedAt` checks (including `.SSH.` trailing-dot spellings and an opened `~/.ssh/public` sub-root). Remaining work is O(depth) normalized prefix lookups in `createProtectedMatcher` and linear normalized prefix comparison in `protectedAt` with zero `path.relative` calls.

`machine-file-search` populates 2,000 ASCII files and 10 Polish accented files across 20 directories plus a 6-folder XDG `user-dirs.dirs`, then runs `placesIn` and three `findFiles` queries (`invoice`, `zazolc`, and a blank query). The 27 remaining operations are the 7 required `placesIn` `realpath` calls (home plus the 6 XDG folders) and 20 `normalize("NFKD")` calls for the 10 non-ASCII filenames across the two non-empty searches.

`machine-android-ui` parses an 822-node nested clickable uiautomator XML dump (20 cards × 40 TextViews inside a clickable wrapper, with XML entities), extracts visible and queried elements via `phoneElements`, and parses 50 `wm size` outputs. Direct XML tag/attribute scanning and bounded 3-word subtree traversal drop regex/text-read operations 21.5×; the remaining 1,076 are 40 `unescapeXml` entity replacements plus one `node.text` read per node and up to three words per clickable card.

`machine-audit-logs` filters a 10,000-line `audit.jsonl` tail (including a torn line and a unicode-escaped tool name) for unfiltered last 200, `failedOnly` last 50, `tool: "run_command"` + `failedOnly` last 20, and `grep: "timeout"` last 10. Backwards scanning and literal pre-filtering leave only the 67 matching JSON entries parsed (50 + 17).

`machine-windows-apps` matches 300 Start menu shortcuts against 500 Uninstall registry entries (by icon, install folder, uninstaller folder, and name) and 400 winget rows (exact and `"…"`-truncated names). Pre-indexing entries and winget rows once leaves 3,000 total reads (four per Uninstall entry, one per winget row, plus `entry.name` reads on the 300 matched shortcuts).

`machine-running-apps` runs `createNativeApps#installed` over 300 apps with `under` directories against 400 running process paths and probes `onPath` twice on a 31-entry `PATH` containing 20 duplicate directories. Precomputing directory prefixes once in `createRunningMatcher` and deduplicating `PATH` directories leaves 400 set iterations and 22 `access` checks (11 unique directories × 2 lookups).

`machine-linux-apps` discovers 100 `.desktop` entries sharing one `TryExec` binary and 40 hicolor PNG/SVG icons across two `XDG_DATA_DIRS`. Caching directory listings in `createIconReader` and memoizing `onPath` in `readDesktopEntries` leaves 40 `stat` calls for the 40 existing icons plus 9 `access` calls for the single unique `TryExec` lookup.

`machine-stacks-merge` runs `engineProjects`, `engineRows`, and `mergeStacks` on 200 compose stacks (1,000 containers). Grouping containers into a `Map` by project in one pass leaves exactly one `row.project` read per container instead of scanning all 1,000 containers for each of the 200 stacks.

`machine-project-listing` parses a 5,000-file NUL-separated remote listing (`parseListing`), runs `PROJECT_IGNORES` (`project-files.ts#ignoreMatcher`) on 5,000 paths and `IGNORES` (`residue.ts#ignoreMatcher`) on 2,000 paths, and classifies 5,000 local vs remote entries (`classify`). Index-based scanning and plain-name `Set` fast paths eliminate all 12,000+ `split` calls and all regex checks on plain-name ignored paths; the 3,000 remaining `RegExp.test` calls are the paths checked against wildcard/multi-segment ignore patterns (`**/target/debug`, `.env.*`, `.mutagen-temporary-*`).

`machine-listing-record` reads a 10,000-entry `ListingRecord` hash cache (plus corrupt and wrong-folder records) and runs `walkLocal` over 400 files in 10 nested folders. Direct structural parsing into Maps and per-segment portability checks (`isPortableSegment`) eliminate all `Object.entries`, `Object.keys`, `Array.prototype.map`, and `String.prototype.split` calls.

`machine-file-decode` reads, edits, and overwrites 15,000-line LF and CRLF files through `readTextFile`, `editTextFile` and `writeTextFile`. Counting newlines with `indexOf` (skipped altogether on LF files) and reusing the existence `stat` in `writeTextFile` and `editTextFile` leave 5 target `stat` calls (one per operation) and 0 newline splits.

## What was tried

- **Stat-caching `readActiveEngine`, `readDeviceConfig`, `readState`, and `readMachineConfig` on `(dev, ino, size, mtimeNs, ctimeNs)`** (kept). Checking size and mtime alone misses atomic replacements with matching length and timestamp; checking file identity and change time notices replacements immediately and clears the cache on read/parse errors or local writes. One `stat` per poll remains to notice external changes.
- **Top-down prefix-memoized `resolvePlaces` and compiled prefix-Map `createProtectedMatcher`** (kept). Calling `realPathOf` independently for all 52 protected places walked up absent platform subtrees (`~/AppData`, `~/Library`, `~/.var`, `~/snap`) 3–5 levels per leaf; resolving top-down from `home` fails once per absent top directory (200 -> 33 `realpath` calls). Compiling normalized places and filtering out places disjoint from `fenceOf`'s roots removes all 152,000 `path.relative` calls; `fenceOf`'s root check intentionally keeps `withinRoots` semantics without applying Windows ADS stripping to allowed roots.
- **ASCII fast path in `find-files.ts#folded`, blank-query short-circuit, and `seenKinds` guard in `placesIn`** (kept). Avoiding `normalize("NFKD")` and `/\p{M}/gu` when all code units are `< 128` preserves exact matching for accented Polish/German names while cutting 6,130 normalize/realpath ops to 27.
- **Index-based XML scanner and 3-word bounded DFS in `android-parse.ts`** (kept). Replacing `matchAll` + per-node `Map` + unconditional `unescapeXml` and capping `collectWordsInside` at 3 visible labels (plus single-read `ownLabel` and reusing Loop 1's labels in Loop 2) cut counted ops from 23,115 to 1,076.
- **Backwards early-stop and literal pre-filter in `logs.ts#filterLines` / `auditPasses`** (kept). Scanning backwards stops at `filter.lines`; rejecting lines lacking `"{"`, lacking `"false"` (for `failedOnly`), or lacking `tool` without `\` escapes (for `tool` filters) skips `parseJsonWith(line, AuditLineSchema)` on non-matching lines while keeping Zod validation on the 67 candidate lines and still matching unicode-escaped JSON strings.
- **One-pass indexing in `windows-apps.ts`, `app-reading.ts#createRunningMatcher`, `linux-apps.ts#createIconReader`, `stacks.ts#mergeStacks`, and `engine-rows.ts#engineProjects`** (kept). Replacing O(N × M) scans with `Map`/`Set` prefix indexes cut Windows app matching 124×, running-app matching 284×, Linux icon/PATH probes 148×, and Compose stack merging 201×. Caching `adoptOwnerPauses`'s marker in memory (`holds.ts`) was rejected because tests delete the marker externally between runs and the check runs only every 15 seconds.
- **Set-based `selectChanges`, plain-name fast paths in `ignoreMatcher`, index-based `parseListing`/`isSafeRelativePath`, direct `parseListingRecord`, and single-stat `files.ts`** (kept). A trie for `selectChanges` or `ignoreMatcher` was unnecessary because prefix sets already bound work by path depth.
- **Fixing `mutagen.ts#formatListedLines`** (kept). While auditing `mutagen.ts`, `formatListedLines` was found to format cached `LiveSession[]` with tabs and swapped `identifier`/`owner` fields instead of `LIST_TEMPLATE`'s `name@owner@identifier` tokens; fixed with a regression test in `retire.integration.test.ts`.

## Not looked at

- CPU instruction counts under Valgrind (`perf:instr`), GC memory footprint over multi-day resident runs, and real OS/filesystem/subprocess latency on Windows and macOS.
- Coincident in-place config/engine overwrites with identical byte size and coarse filesystem timestamps, and network filesystems.
- Changed units without dedicated operation counts: `src/device/config.ts#cachedDeviceConfig`, `src/device/config.ts#writeDeviceConfig`, `src/sync/config.ts#cachedSyncState`, `src/sync/config.ts#updateState`, `src/environments/machine.ts#cachedMachineConfig`, `src/environments/machine.ts#updateMachineConfig`, `src/device/protected-places.ts#countSeps`, `src/device/protected-places.ts#normalizedCache`, `src/device/tools/android-parse.ts#OVERRIDE_SIZE`, `src/device/tools/android-parse.ts#PHYSICAL_SIZE`, `src/device/tools/android-parse.ts#EMPTY_RECT`, `src/device/tools/android-parse.ts#HIERARCHY_ROTATION`, `src/device/tools/android-parse.ts#CONTENT_WORDS_MAX`, `src/device/tools/browse/places.ts#XDG_PATTERNS`, `src/device/tools/browse/places.ts#usualFolders`, `src/device/tools/native-apps/windows-apps.ts#isAppShortcut`, `src/device/tools/native-apps/windows-apps.ts#readWindowsApps`, `src/device/tools/native-apps/app-reading.ts#hasPathUnder`, `src/device/tools/native-apps/app-reading.ts#isRunning`, `src/device/tools/native-apps/linux-apps.ts#flatpakOfIndexed`, `src/device/tools/stacks/stacks.ts#STACK_CONTAINER_STATES`, `src/sync/project/project-local.ts#isJsonString`, `src/sync/project/project-local.ts#isCachedTuple`, `src/device/tools/files.ts#load`, and `src/sync/mutagen.ts#formatListedLines`.
- Remaining unmeasured modules in `_devices/machine` (including `ci-fleet/`, `keyring/`, `power/`, `reach/`, `upkeep/`, `uninstall/`, `device/remote/`, `device/sandbox-rounds/`, and `sync/mirror.ts`).
- No `security/reviewed` claim is made here.
