# Pidfile polling, terminal layout and UI batching, autostart XML and spawns, linger and session display

## What it costs

On 2027-01-02, Bun 1.5.0 on Linux x86-64, Intel Core Ultra 9 275HX, ran all nine package operation tests against `c9939e41972d` and the current code.

```sh
pnpm perf:ops --base c9939e41972d --only local-agent-pid-poll,local-agent-ui-batch,local-agent-layout-tables,local-agent-layout-text,local-agent-autostart-xml,local-agent-autostart-spawns,local-agent-linger,local-agent-session-display,local-agent-session-take
```

| Operation | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `local-agent-pid-poll`, `fs/promises.readFile` calls on the pidfile and `/proc/sys/kernel/random/boot_id` | 1,441 | 2 | 2 |
| `local-agent-ui-batch`, `stdout.write` and `stderr.write` calls | 847 | 75 | 75 |
| `local-agent-layout-tables`, `name` and key property reads across `itemLines`, `fieldLines`, `footnoteLines` and `pickLines` | 900 | 450 | 450 |
| `local-agent-layout-text`, `RegExp` constructions and `replace`/`split`/`Symbol.iterator` calls | 61,050 | 0 | 0 |
| `local-agent-autostart-xml`, `RegExp` constructions and `replaceAll` calls | 199,500 | 0 | 0 |
| `local-agent-autostart-spawns`, `child_process.spawnSync` subprocess spawns | 102 | 45 | 45 |
| `local-agent-linger`, `os.userInfo` calls | 150 | 50 | 50 |
| `local-agent-session-display`, `String.prototype.split` and `slice` calls | 447,500 | 2,500 | 2,500 |
| `local-agent-session-take`, `child_process.spawnSync` subprocess spawns without systemd | 50 | 0 | 0 |

`local-agent-pid-poll` replays one hour of five-second resident `holdPidFile` polls (720 polls) plus one `pidFileBody` call on a real temporary pidfile, then checks atomic replacement with identical length and mtime, `releasePidFile`, and lease restoration. The two remaining reads are one read of `/proc/sys/kernel/random/boot_id` (cached for the process lifetime on Linux; skipped on other platforms) and one read of the pidfile. Each steady poll still executes one `stat` metadata lookup and one `process.kill(pid, 0)` liveness probe.

`local-agent-ui-batch` drives a rich-mode 80-column `createUi` instance during an active step through a 100-item report, 50 key-value fields, 20 wrapped rows, 20 wrapped notes, 20 two-line warnings, a section header, `detail`/`progress` updates, a `finished` block with footnotes, and a `fail` stop block, plus plain-mode `act` narration (`asNarration`) and `asLabel`. Multi-line outputs now erase once, write one joined chunk, and redraw the live line once; the 75 remaining writes are one per discrete UI call rather than three per printed line. Both revisions produced identical final terminal screens and stderr output.

`local-agent-layout-tables` formats 200 items, 100 fields, 50 footnotes and 100 pick rows with mixed ASCII, CJK and emoji labels. Caching each row's label and measured display width in the width-discovery pass removes the second pass and `Math.max(...spread)` call, leaving one property read and one width measurement per entry.

`local-agent-layout-text` renders 200 `liveLine` spinner frames with 2 KiB mixed ASCII/CJK/emoji/ANSI details and control characters, 100 100-word `wrap` calls, 200 `truncate`/`clean`/`displayWidth` calls and 50 `settledLine`/`rowLines`/`stopLines` calls. Direct character-code scanning for CSI escapes, whitespace, control characters and code-point widths removes all 61,050 dynamic `RegExp`, `replace`, `split` and string-iterator calls while returning the same output digest. Warm Bun wall-clock checks on the same inputs measured 14.8× faster `truncate` (2 KiB to 40 cells), 10.7× faster `wrap`, 10.2× faster `liveLine` on long details, 3.0× faster ASCII `displayWidth`, and 2.5× faster CJK/emoji `displayWidth` and `itemLines`.

`local-agent-autostart-xml` builds 500 Windows Task Scheduler XML files, runs 1,000 `windowsTaskDrift` comparisons (matching and drifted exports) and decodes 500 UTF-16LE/UTF-8 tool outputs. Scanning elements by tag name, stripping nested `<Settings>` blocks without dynamic regexes, fast-pathing `xmlUnescape` on `&`, and slicing BOM offsets in `decodeToolOutput` drop all 199,500 dynamic `RegExp` and `replaceAll` passes to 0.

`local-agent-autostart-spawns` runs non-systemd Linux checks (`systemdUserAvailable`, `ensureUserManager`, `inspect`, `register`, `start`, `unregister`), five systemd-booted `register` calls with lingering already enabled, ten Windows missing-task `inspect` fallbacks, and ten Windows `start` calls under a fake `spawnSync` harness. Checking `/run/systemd/system` before spawning `systemctl`, skipping `enableLinger` when `lingerOn() === true`, removing the duplicate `windowsRunValueExists` query in `inspectWindowsTask`, and letting `schtasks /run` answer directly without a preceding `/query` cut spawns from 102 to 45. The 45 remaining spawns are the required `systemctl` (`is-system-running`, `daemon-reload`, `enable`), `schtasks` (`/query`, `/run`), and single `reg query` calls.

`local-agent-linger` calls `enableLinger` 50 times when lingering starts off and verifies the `linger-enabled` marker is written each time. Reading `os.userInfo()` once instead of three times cuts lookups from 150 to 50.

`local-agent-session-display` parses a 150-variable `systemctl --user show-environment` listing 500 times. Scanning line boundaries by index and matching key length before slicing cuts `split` and `slice` calls from 447,500 to 2,500 (five matching display values per listing; 4.2× faster in warm Bun wall-clock time).

`local-agent-session-take` calls `takeSessionDisplay` 50 times on Linux without `/run/systemd/system`, then verifies adoption when systemd is booted. Checking `systemdBooted()` first cuts fruitless `systemctl --user show-environment` spawns from 50 to 0.

## What was tried

- **Stat-caching `livePidRecord` and process-lifetime caching of Linux `boot_id`** (kept). Skipping `stat` entirely via a TTL cache would risk missing a handover to a replacement agent for the TTL window; checking `(dev, ino, size, mtimeNs, ctimeNs)` and always running `isProcessAlive` keeps replacement and exit detection immediate while eliminating 1,439 file reads per hour. A 64-entry map cap bounds memory across short-lived lock paths.
- **Skipping `writeSecretFile` `chmod` on warm directories** (rejected). `writeSecretFile` deliberately re-applies `0o700` on every write as a security invariant in case directory permissions were widened externally, and it is not on a hot polling loop.
- **Single-pass terminal width, fused clean+truncate in `liveLine`, and incremental `wrap` width** (kept). Cleaning `detail` before `truncate` in `liveLine` still scanned the full 2 KiB string (only 2.1× faster vs 10.2× after fusing); `truncateLiveDetail` now stops scanning at the column budget when `limit > 6` and preserves exact output at narrower widths. Disjoint `WIDE`/`ZERO` fast-paths in `charWidth` were verified against the base tables across all 1,114,112 Unicode code points. Keeping an external grapheme-cluster library was rejected to stay bit-for-bit identical to `ic`'s `ui.blood` and `_shared/sandbox-run/src/terminal-layout.fixture.json`.
- **Batching `createUi` multi-line writes above the live spinner** (kept). Writing one combined erase+body+repaint chunk per `items`, `fields`, `row`, `note`, `warn` or `section` call cuts writes 11.3× and eliminates mid-batch terminal flicker; caching `planWeight` and `eraseSequence` and short-circuiting `estimate` during the first 5 seconds avoids repeated work on each 110 ms tick.
- **Index-based tag extraction vs regex alternation without backreference in `windowsTaskFacts`** (kept index-based scanner). Replacing the `\1` backreference with four-way regex alternation regressed warm wall time (75.7 ms vs 50.9 ms for 10,000 calls) because every `<` retried four branches; direct `indexOf` scanning over the four nested block tags and pre-built open/close tag strings removes all per-call `RegExp` allocations while staying 1.7–2.4× faster.
- **Guarding `systemctl` on `/run/systemd/system` and skipping redundant `loginctl`/`reg`/`schtasks` spawns** (kept). Adding a time-based negative cache to `takeSessionDisplay` on systemd-booted hosts was rejected because a desktop session can populate `DISPLAY` moments after boot; guarding only on `/run/systemd/system` has zero false negatives because PID 1 cannot become systemd without a reboot.

## Not looked at

- CPU instruction counts (`perf:instr`), real wall-clock timings on Windows or macOS, and GC pressure under long-lived resident runs.
- Real `systemctl`, `loginctl`, `schtasks.exe`, `reg.exe`, `powershell.exe` and TTY I/O latency (`local-agent-autostart-spawns`, `local-agent-linger` and `local-agent-session-take` stub `child_process.spawnSync` and `fs.existsSync`).
- Coincident in-place pidfile overwrites with identical size and coarse filesystem timestamps, network filesystems, and Windows file identity semantics.
- Changed or added module-level constant and cache declarations without dedicated operation counts: `src/autostart.ts#XML_ESCAPE_CHARS`, `src/autostart.ts#XML_ENTITY`, `src/autostart.ts#NESTED_BLOCKS`, `src/autostart.ts#WINDOWS_TASK_FACT_KEYS`, `src/detached.ts#BOOT_ID_PATH`, `src/detached.ts#cachedLinuxBootToken`, `src/detached.ts#pendingLinuxBootToken`, `src/detached.ts#MAX_PID_CACHE`, `src/detached.ts#pidFileCache`, `src/layout.ts#LIVE_DETAIL_PREFIX`, and `src/layout.ts#LIVE_DETAIL_PREFIX_WIDTH`.
- Unchanged files and paths: `src/home.ts`, `src/launcher.ts`, `src/text.ts`, `src/index.ts`, `spawnDetached`, `spawnThroughStub`, `stopProcess`, `rotateIfLarge`, `claimPidFile`, `beforeSignIn`, `macAutostart`, `startByWriting`, `disableLinger`, `humanDuration`, `widthFrom`, `unicodeSafe`, `estimate`, `headingLines`, `verdictLines`, and `questionLines`.
- No `security/reviewed` claim is made here.
