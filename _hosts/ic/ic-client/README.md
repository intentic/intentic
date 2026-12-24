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

Each has a `.rs` beside it, for the desktop app and the ic of Intel Macs.

- [src/event.blood](src/event.blood): every event, its plain line, and the reader of both.
- [src/stop.blood](src/stop.blood): why a run stopped, and the fix.
- [src/run.blood](src/run.blood): one short `ic` call that returns an answer.
- [src/plan.blood](src/plan.blood): a setup's phases and weights.
- [src/engine.blood](src/engine.blood): the files `ic` keeps about its engine.
