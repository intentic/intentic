# The CLI output protocol

The rules intentic's command-line tools share: what a person types, what they see, and what a program may read.

It binds `ic` ([ui.blood](../../_hosts/ic/src/ui.blood)), `intentic-machine` ([ui.ts](../../_devices/local-agent/src/ui.ts)), the shim kit in every install script, and the image's `intentic` CLI ([output.ts](../../_sandbox/cli/src/lib/output.ts)). Nothing else prints to a person. The `terminal-output` check rejects direct prints in `ic` and `intentic-machine`; machine output that must write directly says why with `// allow(terminal-output): <reason>`.

Rich mode is for people and may change freely. Plain mode is a contract: change it only with its readers.

## Choosing a mode

Picked once, at start:

| `INTENTIC_UI` | Mode |
| --- | --- |
| `rich` | checklist, colour, one repainting status line |
| `plain` | the marker stream, nothing repainted |
| `nested` | lines folded under a parent's running step |
| unset | plain if `INTENTIC_PLAIN=1`, else rich on a terminal and plain otherwise |

`NO_COLOR` turns colour off; `FORCE_COLOR` turns it back on. Use ASCII glyphs where the console cannot draw Unicode. `ic` sets `nested` on an agent installer it spawns only while drawing a checklist itself.

## What a person sees

| Glyph | ASCII | Means | Colour |
| --- | --- | --- | --- |
| `✓` | `+` | done | green (glyph only) |
| `✗` | `x` | stopped, broken | red (glyph and stop headline) |
| `!` | `!` | needs attention | yellow (glyph only) |
| `·` | `-` | skipped, cancelled | dim |
| `⠹` | `\|` `/` `-` `\` | running, on the live line | cyan |
| `?` | `?` | waiting for an answer | cyan |

Cyan marks the one thing to act on. Dim is for time, scope, narration and footnote labels. Bold is for the header and verdict. Other text, and commands to copy, keep the terminal's colour.

Layout: two spaces of margin, glyph at column 3, text at column 6, narration under a step at column 9. A flow's steps have a right-aligned number. Timings are right-aligned and dim. Long text wraps and hangs under its first word. Never break a long word such as a URL. Only the live line truncates.

### Five shapes

Every command draws exactly one, chosen by what it does.

**Flow** (several steps: connect, set up, update, remove):

```text
  intentic · remove a sandbox                                   ic 1.42.0
  sandbox-40ebeea77f90 · recoverable for 7 days

  ✓   1  Stop its containers                                         1.2s
  ✓   2  Remove its network                                          0.1s

  ✓  sandbox-40ebeea77f90 is removed.                           took 1.6s

     4 other sandboxes are still on this device.

     later  bring it back   ic sandbox restore sandbox-40ebeea77f90
```

The header is `intentic · <what this does>` in plain words, then one dim scope line. The verdict is a past-tense sentence. Then, in order: the one address that matters (cyan), the one instruction to act on, and `later` commands.

**Action** (one thing): no header, one live line that settles in place, such as `⠹  Stopping X  ·  waiting for agents   1s` becoming `✓  Stopped X.   2.1s`, then any `later`.

**Report** (read-only): the same glyph column, no timings, dim section headings. An empty report says so in a sentence.

**Question**: state the consequence first.

```text
  ?  Remove sandbox-40ebeea77f90?
     Its agents stop now. /work and /history stay recoverable for 7 days.
     [y/N]
```

- The default is always `N`. Never ask `[Y/n]`.
- A pick list numbers its rows and accepts numbers, `a` for all, `q` to cancel.
- What cannot be undone is confirmed by typing its name (`Type its name to confirm:`). `--yes` never answers it; only `--confirm <name>` does.
- `ic uninstall` preselects option `1` remove everything; `2` keep my sandboxes; `q` cancel. If option 1 would delete sandboxes, ask for their count (`Type 3 to confirm:`). `--yes` keeps every sandbox and saved password; only `--delete-data --confirm <n>` deletes unattended. With nothing to delete it is a plain `[y/N]`.
- "No" prints `·  Cancelled. Nothing changed.` and exits `0`.

**Stop** (failure): the running step settles as `✗` with its time, then on stderr:

```text
  ✗  ic could not be downloaded, and no copy is installed.
     problem: github.com did not answer from this device.
     fix:     check the network, then run the same command again.
```

- The headline says what did not happen. `problem:` says why in terms of the reader's device, keeping the error's own words. `fix:` is one thing to do; a command is the whole value.
- Several failures are numbered, each with its own pair.
- On Windows "Access is denied", the problem says security software may be blocking the file, naming the product Security Center lists, and `fix:` names the folder to allow (`Get-IntenticSecurityAdvice`).
- An unforeseen failure is still a stop block: `The script stopped unexpectedly.`, with `<message> (in step "<label>", at <command> <path>, script line <n>).`

## Words

`intentic` appears once, in the header. Step labels are imperatives without a full stop; verdicts and narration are sentences. A command appears only as a `later` note or `fix:` value, never inside a sentence.

| Say | Not | Means |
| --- | --- | --- |
| device | machine, PC, computer, host | the computer the person types on |
| server | host | a computer elsewhere that runs a sandbox |
| sandbox | box, container | one sandbox |
| remove | clean up, uninstall, reset | take a sandbox off; recoverable 7 days with `ic sandbox restore` |
| delete | purge | erase for good; typed confirmation |
| connect / disconnect | enroll, link, pair, attach | a device joining or leaving |
| update, roll back, rebuild | recreate, swap | change a sandbox's image |
| stop, start, restart | power off, wake | a sandbox's containers |

`uninstall` means only taking intentic itself off a device. Command names keep their spelling; only prose follows the table.

`…` (one character) only on something still running. Spell out plurals, never `(s)`. Durations are `0.3s`, `12s`, `4m`. Do not quote names or paths. No capitals for emphasis.

## What a person types

```sh
curl -fsSL https://intentic.dev/<verb>/<arg> | sh
```

```powershell
irm https://intentic.dev/<verb>/<arg> | iex
```

The verbs and their argument patterns live once, in [one-liner.ts](../../_tools/constants/src/one-liner.ts), read by the site's Worker and every command builder. A non-matching argument is refused with a sentence.

| Verb | Carries | Runs |
| --- | --- | --- |
| `setup/<code>[/<folder>]` | setup code; leaf of the sync folder `~/intentic/<folder>` | `connect` |
| `fix/<code>` | fix code | `fix` |
| `update/`, `rollback/`, `restart/<sandbox>`, `rebuild/<sandbox>/<hash>` | sandbox name | `recreate` |
| `remove[/<sandbox>]` | name, or pick from a list | `ic sandbox remove` |
| `uninstall` | nothing, plus typed flags | `ic uninstall` |
| `device/<host>/<code>`, `sync/<host>/<code>` | sandbox address and its code | `device`, `sync` |

- PowerShell is told by its User-Agent; a trailing `.ps1` or `.sh` overrides. Old flat paths (`/connect`, `/device.ps1`) keep working.
- A setup that cannot be said this way (localhost, another origin, a folder outside `~/intentic/`) keeps its environment-variable command.
- **No secrets in a command.** Setup and fix codes come from the platform and expire within 30 minutes. Device and sync codes are 8 Crockford base32 characters from the sandbox, single-use, 10 minutes; the script spends one first, at the rate-limited `https://<host>/system/redeem/<code>`. A server code stands for a single-use enroll token. A Cloudflare token is typed hidden and not stored.
- Only the sync folder's last segment goes in the URL.
- Flags are long kebab-case (`--yes`, `--now`, `--confirm <name>`, `--json`); PowerShell spells them `-Yes`, `-Confirm`. A one-liner carries none, except `uninstall`, which passes them on: `| sh -s -- --dry-run`, or `& ([scriptblock]::Create((irm https://intentic.dev/uninstall))) -DryRun`.
- Ask for root or administrator at the step that needs it, saying why. Never put `sudo` in the command. A script needing root throughout re-runs itself as `curl -fsSL "$INTENTIC_SCRIPT_URL" | sudo sh`.
- In PowerShell never `exit`: it closes the person's window. Return, and set `$LASTEXITCODE`.

## Scripts

Install scripts only find or download `ic` or `intentic-machine` and hand over. The shared kit and download blocks live in [scripts-kit](../../_site/site/scripts-kit/) and are pasted into each script; `node _tools/checks/scripts-kit.mjs --fix` rewrites drifted copies.

Downloads are checked against the release's `SHA256SUMS`; a mismatch is deleted and the installed copy stays. With no hash tool, no sums file or an unlisted asset, the `ic` block stops unless `IC_SKIP_CHECKSUM=1`; the `intentic-machine` block always stops.

`.ps1` files are pure ASCII: build glyphs from code points and write `...` for `…`.

## Prompts

Questions go to the terminal (`/dev/tty`, `CONIN$`), never stdin, so `curl | sh` can ask. `INTENTIC_NO_PROMPT=1` (exactly `1`) means nobody is there; the desktop app always sets it. An unanswerable question exits `1` with `problem: nobody is at this terminal to answer` and a `fix:` naming the flag.

## Events, for a program

With `INTENTIC_EVENTS=1`, `ic` prints each line as one JSON object on the same stream. `event` is the kind, `text` the plain line, plus its data: `step` (with `weight` in seconds when known), `stage` (`download`, `check`, `swap`), `note`, `bytes` (`done`, `total`), `layer`, `requirement`, `requirementState`, `prefetch`, `move`, `prepared`, `unfinished`, `stop` (`headline`, `problem`, `fix`, `items`) and `result`. Passed-through output stays plain.

- Types are in [ic-client](../../_hosts/ic/ic-client); its tests write the TypeScript in `_shared/sandbox-run/src/generated`.
- `ic features --json` names `events`. An older `ic` ignores the variable.
- `ic` removes the variable from its environment, so children are not asked. Scripts and `intentic-machine` print plain only.
- Read plain lines with `Line::read` and `StopReader` (ic-client) or `eventOf` in `@intentic/sandbox-run/ic-events`. `deviceUpdateStages.ts` handles update sentences from an `ic` without events.

## The plain marker stream

- `intentic: [<phase>] <sentence>` on stdout is a step. Phase ids are `SetupPhase` in `ic-client/src/plan.blood`. `recreate.sh` and `.ps1` also print `[running-ic]` on handing over (never before `list` or `--json` output); the desktop app uses it to report which step failed.
- `intentic: <text>` is narration; an indented line is progress.
- `intentic-requirement: {json}` and `intentic-requirement-state: {json}` come from Windows setup; two rows may be `running` at once. `agent-fetch.ps1` adds `security-software` (action `user`) with `detail` (at most 600 characters), `product`, `path`, `folder`, `version`, `sha256`, in ASCII JSON.
- `intentic-prefetch: {"state","done","total"}` from `ic image prefetch` about every 2 seconds; `state` is `fetching`, `ready`, `elsewhere`, `skipped` or `failed`; sizes in bytes.
- `intentic-move:`, `intentic-fix:`, `intentic-prepare-summary:` carry one JSON object each.
- `ic uninstall` prints no markers; the Windows uninstaller reads `--dry-run --ini <path>`.
- Docker pull and build lines pass through.
- Warnings go to stderr with `intentic: `. A stopped run ends with `error: <message>` on stderr; the desktop app shows the message.

Read by name, so do not change without the reader:

- `removed   <slug> (<n> day(s) left)` from `ic sandbox list`.
- `sandbox updated to …`, `sandbox rolled back to …`, `no newer sandbox image is available yet` from `ic sandbox update`.
- `the setup code is invalid or expired`
- `administrator permission`

In plain mode a row settles as `ok`, `warn`, `FAIL` or `skip` in one column; only failure is upper case.

## Structured output

With `--json`, stdout holds only JSON and human lines go to stderr. Callers read the last stdout line starting with `{` or `[`.

The `intentic` CLI reads `INTENTIC_OUTPUT`: `text` (default and fallback), `json` (one document at the end), `ndjson` (one object per line with `kind` and `t` in epoch milliseconds, ending with `kind: "result"`).

## Exit codes

| Code | Means |
| --- | --- |
| `0` | done, or the person said no |
| `1` | failed, or nobody could answer |
| `2` | bad command line |
| `3` | `ic docker prepare` or `ic sandbox fix`: requirements listed, nothing changed; rerun with consent |
| `4` | sign out or restart, then it resumes |
| `5` | busy; retry later |
