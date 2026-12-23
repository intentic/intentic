# docker-host

Reads what Docker's errors mean and where Docker Desktop is installed, the same way for `ic` and the desktop app.

## Rules

- Standard library only: `ic` is downloaded on every run of a setup script.
- It starts no processes. Each caller runs its own probe under its own time limit and passes the output in.
- An engine refusal is one of three: erroring (a start will not help), access denied (waiting will not help), or down
  (start it).
- Only say "unreachable" when Docker reached no engine at all, so a broken network is not blamed on the engine.

## Key files

- [src/refusal.rs](src/refusal.rs): the kinds of refusal, read off the docker CLI's output.
- [src/desktop_app.rs](src/desktop_app.rs): finding Docker Desktop, also from inside WSL.
- [src/powershell.rs](src/powershell.rs): how both pass a script to PowerShell.
