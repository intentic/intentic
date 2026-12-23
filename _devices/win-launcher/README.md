# win-launcher

`intentic-launch.exe` starts an intentic program on Windows with no console window and its output in a log file.

It exists because hiding a PowerShell window does not work when Windows Terminal is the default console. It also sends Ctrl+Break to console programs and reads the screen for [desktop-automation](../desktop-automation).

```sh
intentic-launch --log <file> [--wait] -- <program> [args...]
```

## Rules

- It must be built as a Windows subsystem program; the build script checks.
- With `--wait` it lives as long as the child, returns its exact exit code, and takes the child down with it. What the child starts to outlive it is left alone.
- Standard library only, to stay small.

## Key files

- [src/main.rs](src/main.rs): arguments, hidden start, log rotation.
- [src/capture.rs](src/capture.rs): screen reading.
- [src/ctrl_break.rs](src/ctrl_break.rs): asking a console program to stop.
- [../../_tools/scripts/build/build-win-launcher.sh](../../_tools/scripts/build/build-win-launcher.sh): build, check and sign.

## Commands

```sh
cargo test --manifest-path _devices/win-launcher/Cargo.toml
bash _tools/scripts/build/build-win-launcher.sh windows-x64
```
