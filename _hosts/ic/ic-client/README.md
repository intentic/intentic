# ic-client

The types `ic` uses to talk to programs, shared by `ic` and the desktop app.

`ic` prints text for a person. With `INTENTIC_EVENTS=1` it prints one JSON event per line, each carrying the same plain
line. The kinds are listed in [cli-output-protocol.md](../../../docs/ops/cli-output-protocol.md).

## Rules

- Only `Event::plain` writes a plain line, so the two forms cannot drift.
- The TypeScript in `_shared/sandbox-run/src/generated` comes from this crate's tests. A stale copy fails the first run
  of `cargo test -p intentic-ic-client` and passes the second.
- Add no dependency `ic` does not already have.

## Key files

- [src/event.rs](src/event.rs): every event, its plain line, and the reader of both.
- [src/stop.rs](src/stop.rs): why a run stopped, and the fix.
- [src/run.rs](src/run.rs): one short `ic` call that returns an answer.
- [src/plan.rs](src/plan.rs): a setup's phases and weights.
- [src/engine.rs](src/engine.rs): the files `ic` keeps about its engine.
