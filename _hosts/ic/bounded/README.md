# bounded

Runs a child process with a time limit and keeps everything it printed, for `ic` and the desktop app.

## Rules

- Choose what the deadline kills. `Tree` kills the child and everything it started. `Child` kills only the child, so
  Ctrl-C in a terminal still reaches it.
- Wait on the child's exit as an event, never by checking on a timer.
- No dependencies: `ic` is downloaded on every run of a setup script, so its size matters.

## Key files

- [src/bounded.blood](src/bounded.blood): the capture, the two kinds of kill, and the wait. [src/live.blood](src/live.blood) is a real
  child and [src/scripted.blood](src/scripted.blood) one for tests.
- [src/lib.rs](src/lib.rs): the same in Rust, for the desktop app and the ic of Intel Macs.
