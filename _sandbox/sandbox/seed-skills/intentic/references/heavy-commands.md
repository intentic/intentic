# Heavy commands: builds, tests, a project's own heavy scripts, and timing runs

Every build, test run, typecheck and install an agent starts takes its turn in one queue shared by every conversation
in this sandbox, and starts by itself once memory and a slot are free. Do not take turns by hand with `flock`, `nice`,
`taskset`, a `-j`, or a loop on `/proc/loadavg` or `free -m`.

## What the queue says, and what to do

- `[queue-run] <rule>: waiting for a free slot …` or `waiting: a command that must run with nothing else heavy beside
  it …`: it starts by itself. Leave it, or run it in the background. The wait is not counted against a `timeout 300`
  in front of the command.
- `it runs alone (…), and until it ends 3 heavy commands wait at the gate`, on a `wait` of your background command:
  others wait on yours, so keep that run short.
- `[heavy] cargo: -j 6 and 6 test threads (…)`: the parallelism the queue chose. Pass `-j N`, `-- --test-threads=N`,
  `CARGO_BUILD_JOBS` or `RUST_TEST_THREADS` only when you need a number. Yours wins.
- `[memory-room] <rule>: holding it: … free`: it waits for room. Stop something of yours (a background job, a dev
  server) or wait.
- `[memory-room] <rule>: not started …`, exit 75: nothing ran. Use fewer jobs or threads (`-j 2`,
  `-- --test-threads=2`), narrow it (`-p <crate>`, `--lib`, `--test <name>`), stop something of yours, run it again
  later, or send it elsewhere with `remote-run -- <command>`.
- `Priced at …` or `[queue-run] learned: …`: the queue sized the command from its earlier runs. Nothing to do.
- `offload: running on <machine> …`: it runs on one of the owner's machines and its changed files come back.
  `INTENTIC_OFFLOAD=0 <command>` runs it here instead. Never set `INTENTIC_HEAVY_HELD`: it skips the queue.
- `[<machine>] lost the link to <machine> …`: keep waiting, and do not run it here instead. Its output, files and exit
  code come back when the runner reconnects. Stopping an offloaded command (Ctrl-C, `timeout`) stops it there too.

What counts as heavy is the owner's to tune, in `/work/.intentic/config/heavy-commands.json`.

## A project's own heavy commands: `<repo>/.intentic/heavy.json`

Declare a script the project knows is heavy (a render, a capture, an e2e suite) in the repository, beside `run.json` and
`checks.json`, instead of a lock in the script or "one at a time" in `AGENTS.md`. It binds every conversation:

```json
{
  "classes": [
    { "id": "motion-capture", "scripts": ["scripts/capture.py"], "memory": "6G", "cpus": 4, "quiet": true },
    { "id": "vfx-render", "scripts": ["scripts/vfxp/run.sh"], "memory": "4G", "group": "render", "exclusive": true },
    { "id": "e2e", "commands": ["npm run e2e"], "memory": "3G", "limit": 1 }
  ]
}
```

| field | meaning |
|---|---|
| `id` | lowercase letters, digits, dashes. Names its rule, pool and the queue's lines |
| `scripts` | repo-relative paths of the scripts, matched whatever runs them |
| `commands` | first words of the commands (`npm run e2e`, `make capture`, `cargo run --release --bin capture`) |
| `memory` | its peak (`6G`, `512M`): what it waits for before starting |
| `limit` | how many may run at once across the sandbox (default 1) |
| `group` | classes naming the same group share one pool, at the lowest limit among them |
| `exclusive` | nothing else heavy runs beside it |
| `cpus` | cores it keeps busy: it starts once that many are idle, and gets `INTENTIC_CPUS` |
| `pin` | with `cpus`, pinned to that many of the idlest cores |
| `quiet` | exclusive, and run in the quiet lane (below) |
| `maxHoldSeconds` | how long it may run before it is stopped (default 1800) |
| `onDeadline` | `skip`: never start beside what it waited for, exit 75 instead (default `run`) |

A script is caught when run through `python3`, `python`, `bash`, `sh`, `uv run`, `make` or `node`, or as
`./scripts/x.py` with a `#!/usr/bin/env <interpreter>` line, and prints `[heavy] <id>: …` as it queues. The daemon reads
the file from the main tree, so write it as an ordinary change to the repository: it binds once it lands. A class that
does not parse is left out and named in the daemon's log.

## The quiet lane, for timing runs: `quiet -- <command>`

For a benchmark, a profile, or a capture whose frames must be steady:

```
quiet [--idle N] [--pin N] [--wait SECONDS] [--max-hold SECONDS] -- <command>
```

It waits for the machine to be calm (`--idle`: cores that must be idle, default three quarters) and for this sandbox's
heavy commands to finish, holds new ones until it ends, pins the command to the `--pin` idlest cores, and prints the
conditions beside the result. Quote those lines with any number it produced. `NOT calm` means other sandboxes kept the
machine busy: run it again later if the number matters. One quiet run goes at a time, so put every case you time into
one, and build before it, never inside it.
