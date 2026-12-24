# win-launcher

`intentic-launch.exe` starts an intentic program on Windows with no console window and its output in a log file.

It exists because hiding a PowerShell window does not work when Windows Terminal is the default console. It also sends Ctrl+Break to console programs and reads the screen for [desktop-automation](../desktop-automation).

```sh
intentic-launch --log <file> [--wait] -- <program> [args...]
```

## Rules

- It must be built as a Windows subsystem program; [win/start.c](win/start.c) says so and the build script checks.
- With `--wait` it lives as long as the child, returns its exact exit code, and takes the child down with it. What the child starts to outlive it is left alone.
- It imports nothing a fresh Windows lacks, and the child inherits its own three handles alone.

## Key files

- [src/launch.blood](src/launch.blood): the hidden start and `--wait`.
- [src/log.blood](src/log.blood): the log file and its rotation.
- [src/capture.blood](src/capture.blood): screen reading.
- [src/ctrl_break.blood](src/ctrl_break.blood): asking a console program to stop.
- [src/win32.blood](src/win32.blood): the calls into Windows.
- [../../_tools/scripts/build/build-win-launcher.sh](../../_tools/scripts/build/build-win-launcher.sh): build, check and sign.

## Commands

```sh
blood test _devices/win-launcher     # after eval "$(_tools/blood/setup.sh)"
bash _tools/scripts/build/build-win-launcher.sh windows-x64
```
