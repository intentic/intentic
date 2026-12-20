# Heavy commands: builds, tests, a project's own heavy scripts, and timing runs

Every build, test run, typecheck and install an agent starts takes its turn in one queue shared by every conversation
in this sandbox: the program is recognised as it starts (`cargo build`, `vitest`, `tsc`, `pnpm test`, whatever line
started it), waits for memory and a slot, then runs. Do not add `flock`, `nice`, `taskset`, a `-j`, or a loop on
`/proc/loadavg` or `free -m` to take turns by hand: the queue already does, across conversations you cannot see.

## What the queue tells you, and what to do

- `[queue-run] <rule>: waiting for a free slot …, held by:` names who holds the slots (pid, conversation, command). It
  starts by itself. Leave it, or run it in the background.
- `[queue-run] <rule>: waiting: a command that must run with nothing else heavy beside it holds this sandbox`: a
  project's exclusive job or a `quiet` run. It starts when that ends.
- A `wait` on your own background command says the same whatever its output went to: `held 22m at the gate: …`,
  `waiting 3m for a slot in the "cargo" pool`, or, when yours runs alone, `it runs alone (…), and until it ends 3 heavy
  commands wait at the gate`: others wait on it, so keep such a run short.
- `[heavy] cargo: -j 6 and 6 test threads (…)` is the parallelism the queue chose for a cargo build, check, clippy, doc
  or test from the shared cores, what is busy and the memory given. Pass `-j N`, `--jobs N`, `-- --test-threads=N`, or
  set `CARGO_BUILD_JOBS` / `RUST_TEST_THREADS` (or `[build] jobs`) only when you need a number: yours wins.
- `[memory-room] <rule>: holding it: 0.1 GiB free …`: less is free than a person's turn needs, under which a heavy
  command would only be killed by the memory guard. It names the processes holding the most. Stop something of yours
  (a background job, a dev server) or wait. It starts by itself once there is room. At its ceiling it ends `not
  started`, exit 75: nothing ran, run it again later.
- `[memory-room] <rule>: holding it: 8.3 GiB free …, short of the 15.5 GiB it asks for. 1 heavy command admitted here
  is still running …`: it waits for heavy work already running to let memory go, up to the slot's wait (15 minutes).
  Short of what it asks, it starts with what there is (cargo sizes its jobs to it) only once waiting cannot help or at
  that ceiling, and only when its price is a rule's guess.
- `` [memory-room] <rule>: not started: `cargo test …` peaked at 12.6 GiB …, and … only 8.3 GiB is free `` (exit 75):
  the same command took more than is free on its last runs, and waiting would not free more. Run it with fewer jobs
  or threads (`-j 2`, `-- --test-threads=2`), narrow it (`-p <crate>`, `--lib`, `--test <name>`), stop something of
  yours, or send it elsewhere with `remote-run -- <command>`.
- `` … Priced at 11.2 GiB: `cargo test --lib -p integra-render` peaked at 9.7 GiB on its last run. ``: it waited for
  more than its rule's price because it took that much before. The queue measures every command it starts (the whole
  process tree, resident and swapped) and prices the next run of the same command at its largest peak of the last five
  runs within two weeks, plus 15%, never more than the sandbox's memory. The same command means the same rule,
  repository, folder, program, subcommand, package or target selectors (`-p`, `--lib`, `--test`, `--workspace`,
  `--all-targets`, `--target`, `--release`, features) and `-j` / `--test-threads`. A test filter, an environment
  variable, `timeout`, a redirection or a pipe does not make it different. There is nothing to do. A lighter command
  keeps its old price until five newer runs or two weeks pass. A narrowed one (`-p one-crate`) has a record of its own.
- `` [queue-run] learned: `python3 tools/gen.py` peaked at 3.5 GiB on its last run, so it takes its turn with this
  sandbox's heavy commands, priced at 4.0 GiB. ``: a line no rule names (a script, a binary run by path) held 1 GiB or
  more last time it ran outside the queue, so the next run of the same line (same commands and arguments, repository
  and folder, from any worktree) waits like a build, priced at that peak plus 15%. Once five newer runs, or two weeks,
  stay under 1 GiB, it runs straight away again. Codex and Cursor turns' shells are neither measured nor queued this
  way.
- `offload: running on <machine>, where the owner's Offloaded work setting sends <kind> commands`: the command runs on
  one of the owner's machines and its changed files come back. `INTENTIC_OFFLOAD=0 <command>` runs it here instead,
  behind this queue. Never set `INTENTIC_HEAVY_HELD`: it skips the queue.
- `[<machine>] lost the link to <machine>; the command carries on there…`: keep waiting. Once the runner reconnects its
  output, files and exit code come back. It fails only if the runner restarted or stayed away ten minutes, and says
  which. A drop is no reason to run commands here.
- Stopping an offloaded command (Ctrl-C, `timeout`, your turn stopped) stops it there. One stopped before it started
  there ends with exit 143 and is not run here either.

What counts as heavy is the owner's to tune in `/work/.intentic/config/heavy-commands.json` (only what differs from
the shipped rules: `ruleEdits` change a rule by id, or add one with a `pattern`, which may be `exclusive`, `quiet`,
`cpus` or `pin` like a class below).

## A project's own heavy commands: `<repo>/.intentic/heavy.json`

A script the project knows is heavy (a software-rendered capture, a render, an e2e suite) is declared in the
repository, beside `run.json` and `checks.json`, so it binds every conversation. It replaces a lock inside the script
and "one at a time" prose in `AGENTS.md`:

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
| `cpus` | cores it keeps busy: it starts once that many are idle (at most 2 minutes), and gets `INTENTIC_CPUS` |
| `pin` | with `cpus`, pinned to that many of the idlest cores |
| `quiet` | exclusive, and run as `quiet` runs (below) |
| `maxHoldSeconds` | how long it may run before it is stopped (default 1800) |
| `onDeadline` | `skip`: never start beside what it waited for, exit 75 instead (default `run`) |

A script is caught when run as `python3 scripts/x.py`, `python …`, `bash …`, `sh …`, `uv run …`, through `make`, by
`node`, or as `./scripts/x.py` with a `#!/usr/bin/env <interpreter>` first line (an absolute interpreter line is caught
only through one of those). It prints `[heavy] <id>: a heavy command this project declares …` as it queues. The daemon
reads every repository's file from the main tree before each command. A class that does not parse is left out and
named in its log. Write it as an ordinary change to the repository.

## The quiet lane: `quiet -- <command>`

For a measurement of time (a benchmark, a profile, a capture whose frames must be steady):

```
quiet [--idle N] [--pin N] [--wait SECONDS] [--max-hold SECONDS] -- <command>
```

It waits, holding nothing, for the machine to be calm (`--idle`: cores that must be idle, default three quarters,
counting only load from outside this sandbox), then for this sandbox's running heavy commands to finish. It holds every
new heavy command until it ends, optionally pins the command to the `--pin` idlest cores, and prints the conditions
beside the result:

```
[quiet] starting: 1.2 of 16 cores busy outside this sandbox (0.4 in it), load 3.1 4.0 6.2, pinned to cores 12,13. …
[quiet] exit 0 after 41.2s. Ran under: before, …; while it ran, everything else kept 0.4 cores busy (it used 3.9); after, load 4.1 …
```

The calm wait lasts only while outside load is easing. After 30 seconds without easing the run starts and says
`NOT calm (…, not easing …)`, since this sandbox cannot hold other sandboxes off. Quote those lines with any number it
produced, and run it again later if it matters. `--wait` (600 s) is the most it ever waits. Only one quiet run goes at
a time: put every case you time into one, and build before it, never inside it.
