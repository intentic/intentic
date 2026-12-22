# ic-client

What `ic` says to a program, and what it keeps on disk for one: the types `ic` writes and the desktop app reads, in one crate so neither copies the other.

- `ic` prints prose for a person. A program sets `INTENTIC_EVENTS=1` (`EVENTS_ENV`) and gets one JSON `Event` per line
  instead, each with the plain line it stands for as `text`. `Event::plain` is the only place that writes a plain line,
  so the two forms cannot drift. [docs/ops/cli-output-protocol.md](../../../docs/ops/cli-output-protocol.md) lists the
  kinds.
- `Line::read` takes any line of a run: an event as it is, and a plain line of an install script, of `intentic-machine`
  or of an `ic` from before events as the event it amounts to. `StopReader` hears a whole run and answers why it stopped:
  its last `Stop` with the problem and the fix, else the last thing it said.
- `ask` runs `ic` for one answer under a time limit and hands back that answer, or the stop.
- `setup_plan` is the plan of a setup: its phases, and what each weighs in seconds.
- `engine` holds the files `ic` keeps about its own engine in `~/.intentic/engine/`. The app reads them before every
  `docker` it spawns, too often to run a command for.
- The TypeScript of the events and the plans is generated: `cargo test -p intentic-ic-client` writes
  `_shared/sandbox-run/src/generated` and fails when what was there had gone stale, so a second run passes.
- A member of [ic](..)'s Cargo workspace (like [bounded](../bounded) and [docker-host](../docker-host)) and a path
  dependency of the desktop app's Tauri crate. It adds no dependency `ic` did not have; ts-rs is for its tests alone.

## Key files

- [src/event.rs](src/event.rs) — every kind of event, its plain line, and the reader of both.
- [src/stop.rs](src/stop.rs) — a stop, and what a run's last words were.
- [src/run.rs](src/run.rs) — one short `ic` call, asked for its answer.
- [src/plan.rs](src/plan.rs) — a setup's phases and weights.
- [src/engine.rs](src/engine.rs) — the engine's record, background setting, hold and running move.
- [src/tests.rs](src/tests.rs) — both forms held together, and the generated TypeScript.
