# Speed of local-agent

## What it costs

### CPU instructions (Valgrind Cachegrind)

Cachegrind 3.24.0 counted guest instructions on Linux x86-64, Intel Core Ultra 9 275HX, Node 26.15.1 on 2027-01-02. Both scenarios ran with the same probe against `c9939e41972d` and the current code, producing identical JSON results on both sides.

```sh
pnpm perf:instr --base c9939e41972d --only local-agent-layout,local-agent-session-display
pnpm perf:instr --only local-agent-layout,local-agent-session-display
```

| Scenario | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `local-agent-layout`, full rich CLI run, 200 live frames, 100 wraps and 200 truncations | 314,173,633 | 109,625,692 | 135,000,000 |
| `local-agent-session-display`, 500 parses of a 150-variable environment (`sessionDisplayIn`) | 149,955,307 | 9,482,819 | 12,000,000 |

`local-agent-layout` drives `createUi` in rich colour mode at 80 columns through a 100-item report, 50 fields, 20 wrapped rows, 20 wrapped notes, 20 two-line warnings, 200 live spinner updates with 2 KiB mixed ASCII/CJK/emoji/ANSI details and control characters, `quiet`, `finished` with footnotes, and `fail`, plus a plain-mode run (`act`, `items`, `section`, `fields`, `row`, `done`), 100 100-word `wrap` calls, 200 `truncate` calls, `asLabel`, `humanDuration`, and `estimate`. Direct character-code scanning, fused detail cleaning/truncation, incremental wrap width, single-pass table alignment, and batched live-line output cut instructions by 65.1% (2.87×). Remaining instructions go to scanning output bytes, building template strings, and computing the SHA-256 verification digests.

`local-agent-session-display` parses a 150-variable `systemctl --user show-environment` listing 500 times (including quoted `$'...'` values and all five display variables). Searching directly for the five display key prefixes via `extractDisplayValue` cuts instructions by 93.7% (15.8×). Remaining instructions go to ten `indexOf` scans and five value slices per call.

### Operation counts (`perf:ops`)

On 2027-01-02, Bun 1.5.0 on Linux x86-64, Intel Core Ultra 9 275HX, ran all ten package operation tests against `c9939e41972d` and the current code.

```sh
pnpm perf:ops --base c9939e41972d --only local-agent-pid-poll,local-agent-stub-fail,local-agent-ui-batch,local-agent-layout-tables,local-agent-layout-text,local-agent-autostart-xml,local-agent-autostart-spawns,local-agent-linger,local-agent-session-display,local-agent-session-take
```

| Operation | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `local-agent-pid-poll`, `fs/promises.readFile` calls on the pidfile and `/proc/sys/kernel/random/boot_id` | 1,441 | 2 | 2 |
| `local-agent-stub-fail`, `node:timers/promises` `setTimeout` drain waits | 5 | 0 | 0 |
| `local-agent-ui-batch`, `stdout.write` and `stderr.write` calls | 847 | 75 | 75 |
| `local-agent-layout-tables`, `name` and key property reads across `itemLines`, `fieldLines`, `footnoteLines` and `pickLines` | 900 | 450 | 450 |
| `local-agent-layout-text`, `RegExp` constructions and `replace`/`split`/`Symbol.iterator` calls | 62,900 | 0 | 0 |
| `local-agent-autostart-xml`, `RegExp` constructions and `replaceAll` calls | 199,524 | 0 | 0 |
| `local-agent-autostart-spawns`, `child_process.spawnSync` subprocess spawns | 127 | 50 | 50 |
| `local-agent-linger`, `os.userInfo` calls | 150 | 50 | 50 |
| `local-agent-session-display`, `String.prototype.split` and `slice` calls | 447,500 | 2,500 | 2,500 |
| `local-agent-session-take`, `child_process.spawnSync` subprocess spawns without systemd | 50 | 0 | 0 |

`local-agent-pid-poll` replays one hour of five-second resident `holdPidFile` polls (720 polls) plus one `pidFileBody` call on a real temporary pidfile, then checks atomic replacement with identical length and mtime, `releasePidFile`, and lease restoration. The two remaining reads are one read of `/proc/sys/kernel/random/boot_id` (cached for the process lifetime on Linux; skipped on other platforms) and one read of the pidfile. Each steady poll still runs one `stat` lookup and one `process.kill(pid, 0)` liveness probe.

`local-agent-stub-fail` runs five failing `spawnThroughStub` launches whose stub prints an error to stderr and exits 1. Rejecting as soon as `stderr` ends (with `STUB_DRAIN_MS` as an upper-bound fallback timer) avoids sleeping 250 ms per failure while preserving the stderr message.

`local-agent-ui-batch` drives a rich-mode 80-column `createUi` instance during an active step through a 100-item report, 50 key-value fields, 20 wrapped rows, 20 wrapped notes, 20 two-line warnings, a section header, `detail`/`progress` updates, a `finished` block with footnotes, and a `fail` stop block, plus plain-mode `act` narration (`asNarration`) and `asLabel`. Multi-line outputs now erase once, write one joined chunk, and redraw the live line once; the 75 remaining writes are one per discrete UI call rather than three per printed line.

`local-agent-layout-tables` formats 200 items, 100 fields, 50 footnotes and 100 pick rows with mixed ASCII, CJK and emoji labels. Caching each row's label and measured display width in the width-discovery pass leaves one property read and one width scan per entry.

`local-agent-layout-text` renders 200 `liveLine` spinner frames with 2 KiB mixed ASCII/CJK/emoji/ANSI details and control characters, 100 100-word `wrap` calls, 200 `truncate`/`clean`/`displayWidth` calls and 50 `settledLine`/`rowLines`/`questionLines`/`stopLines` calls with zero dynamic `RegExp`, `replace`, `split` or string-iterator allocations.

`local-agent-autostart-xml` builds 500 Windows Task Scheduler XML files, runs 1,000 `windowsTaskDrift` comparisons (matching and drifted exports), generates `windowsBeforeSignInTaskXml`, `linuxDesktopEntry`, `macLaunchAgentXml`, and `systemdUserUnit`, and decodes 500 UTF-16LE/UTF-8 tool outputs with zero dynamic `RegExp` or `replaceAll` passes.

`local-agent-autostart-spawns` runs non-systemd Linux checks (`systemdUserAvailable`, `ensureUserManager`, `inspect`, `register`, `start`, `unregister`), five systemd-booted `register` calls with lingering already enabled, five `disableLinger` calls when lingering is already off, ten Windows missing-task `inspect` fallbacks, ten Windows `start` calls, five `beforeSignIn` checks without `beforeSignInArgs`, and five macOS `start` (missing plist), `inspect` (stale plist), and `unregister` (successful `bootout`) passes under a fake `spawnSync` harness. The 50 remaining spawns are the required `systemctl`, `schtasks`, single `reg query`, and `launchctl bootout` calls.

`local-agent-linger` calls `enableLinger` 50 times when lingering starts off and writes the `linger-enabled` marker each time, reading `os.userInfo()` once per call instead of three times.

`local-agent-session-display` parses a 150-variable `systemctl --user show-environment` listing 500 times, slicing only the five matching display values per call.

`local-agent-session-take` calls `takeSessionDisplay` 50 times on Linux without `/run/systemd/system` (zero `systemctl` spawns), then verifies adoption when systemd is booted.

## What was tried

- **Prefix-searching the five display keys vs line-by-line index scanning in `sessionDisplayIn`** (kept prefix search). Scanning every line with `indexOf("\n")` and `indexOf("=")` cut Bun `slice` calls from 447,500 to 2,500, but under Valgrind Cachegrind on V8/Node 26 it regressed instructions by +4.8% (149,954,075 to 157,149,943) because of 300 per-line `indexOf` calls. Searching directly for the five display key prefixes (`extractDisplayValue`) kept the same 2,500 slices while dropping instructions by 93.7% (149,955,307 to 9,482,819).
- **Stat-caching `livePidRecord` and process-lifetime caching of Linux `boot_id`** (kept). Skipping `stat` via a TTL cache would risk missing a handover to a replacement agent; checking `(dev, ino, size, mtimeNs, ctimeNs)` and always running `isProcessAlive` keeps replacement and exit detection immediate while cutting 1,439 file reads per hour. A 64-entry map cap bounds memory across short-lived lock paths.
- **Rejecting failing `spawnThroughStub` launches on `stderr` `end`** (kept). Waiting unconditionally on `setTimeout(STUB_DRAIN_MS)` stalled every failed stub launch for 250 ms even after the stub closed stderr; listening for `stderr` `end` with a cancellable `STUB_DRAIN_MS` fallback cuts drain sleeps from 5 to 0 while preserving error messages.
- **Skipping `writeSecretFile` `chmod` on warm directories** (rejected). `writeSecretFile` deliberately re-applies `0o700` on every write as a security invariant in case directory permissions were widened externally, and it is not on a hot polling loop.
- **Single-pass terminal width, fused clean+truncate in `liveLine`, and incremental `wrap` width** (kept). Cleaning `detail` before `truncate` in `liveLine` still scanned the full 2 KiB string; `truncateLiveDetail` stops scanning at the column budget when `limit > 6` and preserves exact output at narrower widths. Disjoint `WIDE`/`ZERO` fast-paths in `charWidth` were verified against the base tables across all 1,114,112 Unicode code points. Replacing the tables with a third-party grapheme library was rejected to stay bit-for-bit identical to `ic`'s `ui.blood` and `_shared/sandbox-run/src/terminal-layout.fixture.json`.
- **Batching `createUi` multi-line writes above the live spinner** (kept). Writing one combined erase+body+repaint chunk per `items`, `fields`, `row`, `note`, `warn` or `section` call cuts writes 11.3× and eliminates mid-batch terminal flicker; caching `planWeight` and `eraseSequence` and short-circuiting `estimate` during the first 5 seconds avoids repeated work on each 110 ms tick.
- **Index-based tag extraction vs regex alternation without backreference in `windowsTaskFacts`** (kept index-based scanner). Replacing the `\1` backreference with four-way regex alternation regressed warm wall time (75.7 ms vs 50.9 ms for 10,000 calls) because every `<` retried four branches; direct `indexOf` scanning over the four nested block tags and explicit fact fields removes all per-call `RegExp` allocations.
- **Guarding OS tool spawns on boot/file/linger state** (kept). Guarding `systemctl` on `/run/systemd/system`, `macAutostart.start` and `unload` on plist presence and `bootout` exit status, `disableLinger` on `lingerOn() === false`, and `beforeSignIn` on `beforeSignInArgs` before `windowsLaunchStub` eliminates fruitless spawns and `existsSync` checks. Adding a time-based negative cache to `takeSessionDisplay` on systemd-booted hosts was rejected because a desktop session can populate `DISPLAY` moments after boot.

## Not looked at

- Real Windows Task Scheduler, PowerShell, registry, macOS `launchctl`, Linux `systemctl`/`loginctl`, and TTY kernel I/O latency (`local-agent-autostart-spawns`, `local-agent-linger`, and `local-agent-session-take` stub `child_process.spawnSync` and `fs.existsSync`).
- Instruction counts on arm64, Windows, or macOS, and GC memory footprint across multi-day resident runs.
- Coincident in-place pidfile overwrites with identical byte size and coarse filesystem timestamps, network filesystems, and Windows file identity semantics.
- No `security/reviewed` claim is made here.

## Perf proof

```json
{
    "fixed": {
        "src/autostart.ts#WINDOWS_RUN_KEY": "Constant Windows registry path string literal.",
        "src/autostart.ts#linuxDesktopPath": "One homedir lookup and path.join of fixed segments.",
        "src/autostart.ts#macPlistPath": "One homedir lookup and path.join of fixed segments.",
        "src/autostart.ts#systemdUnitName": "One template string over spec.id.",
        "src/autostart.ts#systemdUnitPath": "One homedir lookup and path.join of fixed segments.",
        "src/autostart.ts#regExe": "One env read and path.join of three constant segments.",
        "src/autostart.ts#reason": "One delegation to errorMessage.",
        "src/autostart.ts#TOOL_TIMEOUT_MS": "Constant timeout integer literal.",
        "src/autostart.ts#runTool": "Single bounded synchronous subprocess invocation wrapper.",
        "src/autostart.ts#register": "Single runTool call plus error-message formatting on non-zero exit.",
        "src/autostart.ts#windowsRunAddArgs": "Builds one fixed-shape reg.exe argv from a small CLI launcher argv.",
        "src/autostart.ts#windowsRunDeleteArgs": "Delegates to windowsRunValueDeleteArgs with one string.",
        "src/autostart.ts#windowsRunValueAddArgs": "Returns a fixed 9-element string array.",
        "src/autostart.ts#windowsRunValueDeleteArgs": "Returns a fixed 5-element string array.",
        "src/autostart.ts#WINDOWS_WATCHDOG_MINUTES": "Constant integer literal.",
        "src/autostart.ts#WINDOWS_RESTART_COUNT": "Constant integer literal.",
        "src/autostart.ts#schtasksExe": "One env read and path.join of three constant segments.",
        "src/autostart.ts#windowsAccount": "Reads two env variables and joins them once.",
        "src/autostart.ts#XML_ESCAPE_CHARS": "Constant module-level RegExp compiled once at module load.",
        "src/autostart.ts#TASK_PRIORITY": "Constant 2-entry priority lookup map.",
        "src/autostart.ts#windowsTaskCreateArgs": "Returns a fixed 6-element string array.",
        "src/autostart.ts#windowsTaskDeleteArgs": "Returns a fixed 4-element string array.",
        "src/autostart.ts#registerWindowsTask": "One-shot task registration: one temp XML write, one schtasks call, one cleanup.",
        "src/autostart.ts#setWindowsRunValue": "One-shot reg.exe add invocation.",
        "src/autostart.ts#clearWindowsRunValue": "One-shot reg.exe delete invocation.",
        "src/autostart.ts#windowsTaskQueryArgs": "Returns a fixed 3-element string array.",
        "src/autostart.ts#windowsTaskExportArgs": "Returns a fixed 4-element string array.",
        "src/autostart.ts#windowsTaskRunArgs": "Returns a fixed 3-element string array.",
        "src/autostart.ts#quietly": "Single runTool call checking exitCode === 0.",
        "src/autostart.ts#windowsTaskExists": "Single quietly(schtasks /query) check.",
        "src/autostart.ts#windowsRunValueExists": "Single quietly(reg query) check.",
        "src/autostart.ts#XML_ENTITY": "Constant module-level RegExp compiled once at module load.",
        "src/autostart.ts#SETTING_DEFAULTS": "Constant 7-entry default settings dictionary.",
        "src/autostart.ts#NESTED_BLOCKS": "Constant 4-entry table of Task Scheduler nested XML tag pairs.",
        "src/autostart.ts#WINDOWS_TASK_FACT_KEYS": "Constant 14-entry list of task fact property names.",
        "src/autostart.ts#readWindowsTaskXml": "One delegation to readTaskXmlNamed.",
        "src/autostart.ts#powershellExe": "One env read and path.join of constant segments.",
        "src/autostart.ts#psQuoted": "Single replaceAll over one short task name or argument string.",
        "src/autostart.ts#readTaskXmlNamed": "Bounded at most 2-try subprocess read (PowerShell then schtasks fallback).",
        "src/autostart.ts#BEFORE_SIGN_IN_SUFFIX": "Constant string literal.",
        "src/autostart.ts#beforeSignInTaskName": "One string concatenation.",
        "src/autostart.ts#BeforeSignInRefused": "Error subclass constructor storing one boolean field.",
        "src/autostart.ts#ELEVATED_TIMEOUT_MS": "Constant timeout integer literal.",
        "src/autostart.ts#DECLINED_EXIT": "Constant exit-code integer literal.",
        "src/autostart.ts#elevatedSchtasksScript": "Builds one fixed 8-line PowerShell wrapper string.",
        "src/autostart.ts#runElevatedSchtasks": "One-shot UAC-elevated PowerShell invocation on user opt-in.",
        "src/autostart.ts#SYSTEMD_ESCAPE": "Constant module-level RegExp compiled once at module load.",
        "src/autostart.ts#supervisedPath": "One posix.join and fixed 4-entry PATH string.",
        "src/autostart.ts#ROTATE_LOG_SH": "Constant shell one-liner string literal.",
        "src/autostart.ts#keepsTask": "Fixed boolean check on an EntryInspection result.",
        "src/autostart.ts#currentEntry": "Single readFile of one small autostart entry file.",
        "src/autostart.ts#autostartFolderIsRead": "Two-term boolean expression.",
        "src/autostart.ts#INTENTIC_OS_RELEASE": "Constant path string literal.",
        "src/autostart.ts#startByWriting": "One existsSync, one readFile and one writeFile of one small desktop entry.",
        "src/autostart.ts#noAutostart": "Returns constant no-op Autostart methods.",
        "src/detached.ts#isProcessAlive": "Single process.kill(pid, 0) probe.",
        "src/detached.ts#BOOT_ID_PATH": "Constant path string literal.",
        "src/detached.ts#cachedLinuxBootToken": "Single-slot process-lifetime cache binding for Linux boot_id.",
        "src/detached.ts#pendingLinuxBootToken": "Single in-flight promise slot coalescing concurrent cold boot_id reads.",
        "src/detached.ts#SAME_BOOT_MS": "Constant tolerance integer literal.",
        "src/detached.ts#sameBoot": "O(1) prefix check and string or timestamp comparison.",
        "src/detached.ts#text": "O(1) non-empty string guard.",
        "src/detached.ts#parsePidFile": "Parses one ~80-byte JSON pidfile with 4 scalar field checks.",
        "src/detached.ts#MAX_PID_CACHE": "Constant integer cap (64) bounding pidFileCache.",
        "src/detached.ts#pidFileCache": "Module-level Map bounded to at most MAX_PID_CACHE (64) entries.",
        "src/detached.ts#livePid": "One delegation to livePidRecord reading .pid.",
        "src/detached.ts#CLAIM_SETTLE_MS": "Constant settle duration integer literal.",
        "src/detached.ts#claimPidFile": "One-shot startup claim: two livePidRecord checks, one atomic write and one fixed 150 ms settle.",
        "src/detached.ts#STOP_POLL_MS": "Constant poll interval integer literal.",
        "src/detached.ts#stopProcess": "One-shot SIGTERM followed by bounded signal-0 polling up to caller timeoutMs.",
        "src/detached.ts#SETTLE_MS": "Constant settle window integer literal.",
        "src/detached.ts#SETTLE_POLL_MS": "Constant poll interval integer literal.",
        "src/detached.ts#STUB_REPLY_MS": "Constant stub reply timeout integer literal.",
        "src/detached.ts#STUB_DRAIN_MS": "Constant stderr drain bound integer literal.",
        "src/detached.ts#LOG_ROTATE_BYTES": "Constant 8 MiB rotation threshold literal.",
        "src/detached.ts#rotateIfLarge": "Single stat and conditional rename of one log file.",
        "src/detached.ts#ensureLogFolder": "Single recursive mkdir on one log directory.",
        "src/detached.ts#spawnHere": "One-shot openSync, spawn, closeSync and unref for one background process.",
        "src/detached.ts#spawnDetached": "One-shot background launch with bounded startup settle check.",
        "src/home.ts#homeDir": "One platform check, one env lookup and os.homedir fallback.",
        "src/home.ts#agentHomeIn": "Two path.join calls.",
        "src/home.ts#agentHome": "Delegates to agentHomeIn(homeDir(), name).",
        "src/home.ts#writeSecretFile": "Fixed 3-step secure write (mkdir, chmod 0700, atomic write 0600); chmod is a required security invariant.",
        "src/index.ts#export ./home.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./session-display.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./launcher.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./autostart.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./detached.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./linger.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./text.js": "ESM re-export declaration with no runtime work past module load.",
        "src/index.ts#export ./ui.js": "ESM re-export declaration with no runtime work past module load.",
        "src/launcher.ts#isBunVirtualEntry": "Two substring checks on process.argv[1].",
        "src/launcher.ts#cliLauncher": "Reads process.argv[1] and returns a 1- or 2-element launcher tuple.",
        "src/launcher.ts#quotedCommandLine": "Quotes and joins a small CLI argv array (typically 2 to 8 elements).",
        "src/launcher.ts#WINDOWS_LAUNCH_STUB": "Constant executable name string literal.",
        "src/launcher.ts#windowsLaunchStub": "Platform guard plus one existsSync beside the binary.",
        "src/launcher.ts#stubCommand": "Prepends 4 fixed flags onto a small CLI argv array.",
        "src/layout.ts#UNICODE": "Constant glyph table literal.",
        "src/layout.ts#ASCII": "Constant ASCII glyph table literal.",
        "src/layout.ts#DIM": "Constant ANSI escape string literal.",
        "src/layout.ts#BOLD": "Constant ANSI escape string literal.",
        "src/layout.ts#GREEN": "Constant ANSI escape string literal.",
        "src/layout.ts#RED": "Constant ANSI escape string literal.",
        "src/layout.ts#YELLOW": "Constant ANSI escape string literal.",
        "src/layout.ts#CYAN": "Constant ANSI escape string literal.",
        "src/layout.ts#RESET": "Constant ANSI escape string literal.",
        "src/layout.ts#WIDE": "Constant sorted Unicode 15.1 East Asian Wide range table (84 pairs).",
        "src/layout.ts#ZERO": "Constant sorted Unicode 15.1 zero-width range table (44 pairs).",
        "src/layout.ts#length": "Constant alias binding to displayWidth.",
        "src/layout.ts#LIVE_DETAIL_PREFIX": "Constant 5-cell separator string literal.",
        "src/layout.ts#LIVE_DETAIL_PREFIX_WIDTH": "Constant integer cell width literal (5).",
        "src/layout.ts#CANCELLED": "Constant message string literal.",
        "src/linger.ts#{ dirname, join }": "Module-level destructuring of posix path helpers.",
        "src/linger.ts#lingerFile": "One posix.join of two strings.",
        "src/linger.ts#lingerMarkerPath": "One posix.dirname and posix.join.",
        "src/linger.ts#userName": "Single os.userInfo().username read.",
        "src/linger.ts#lingerOn": "Single existsSync on /var/lib/systemd/linger/<user>.",
        "src/linger.ts#LOGINCTL_TIMEOUT_MS": "Constant timeout integer literal.",
        "src/linger.ts#lingerArgs": "Returns a 1- or 2-element string array.",
        "src/text.ts#agentException": "One-line delegation to errorMessage.",
        "src/ui.ts#export ./layout.js": "ESM re-export declaration with no runtime work past module load.",
        "src/ui.ts#TICK_MS": "Constant spinner interval integer literal.",
        "src/ui.ts#ESTIMATE_FLOOR_SECONDS": "Constant threshold integer literal.",
        "src/ui.ts#MIN_WIDTH": "Constant integer literal.",
        "src/ui.ts#MAX_WIDTH": "Constant integer literal.",
        "src/ui.ts#NAMES": "Constant 4-entry Set of preserved proper names.",
        "src/user-manager.ts#SYSTEMD_LIVE_STATES": "Constant 6-entry Set of live systemd user-manager state strings.",
        "src/user-manager.ts#SYSTEMCTL_TIMEOUT_MS": "Constant timeout integer literal.",
        "src/user-manager.ts#MANAGER_START_MS": "Constant timeout integer literal.",
        "src/user-manager.ts#MANAGER_POLL_MS": "Constant poll interval integer literal.",
        "src/user-manager.ts#SYSTEMD_BOOTED_MARKER": "Constant path string literal.",
        "src/user-manager.ts#runtimeDirToAdopt": "One env check and one exists callback on /run/user/<uid>.",
        "src/user-manager.ts#adoptUserRuntimeDir": "One call to runtimeDirToAdopt and conditional env assignment."
    }
}
```
