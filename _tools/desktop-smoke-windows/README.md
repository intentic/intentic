# desktop-smoke-windows

Installs the shipped Windows installer on a real Windows machine and checks what the app does.

`windows-smoke.yml` runs it. A release's `install` runs on GitHub's Windows machine, the rest on [ours](../../docs/ops/ci-runner-windows.md) when there is one.

| Command | Checks | Needs |
| --- | --- | --- |
| `doctor` | the machine can answer | |
| `install` | installer and `intentic://` links; gates every release | Docker or intentic's engine |
| `setup` | the installed script brings up a sandbox | Docker |
| `agents` | one agent turn | `INTENTIC_AGENT_AUTH_VOLUME` |
| `engine` | intentic's own engine, and moving a sandbox to it | engine tarball |
| `outage` | the offline page when intentic is down | the app `install` left |
| `teardown` | puts the machine back | |

## Rules

- It reads real windows, so it needs a signed-in desktop session.
- `install --keep-installed` leaves the app for `setup` and `agents`.
- `engine` uses its own home and WSL distro, so the runner's own setup is not touched.
- A failure does not stop the run. The exit code is the number of failures.
- Strings shared with the Linux test live in `constants.ts`.

## Running

```sh
pnpm turbo run build --filter=@intentic/desktop-smoke-windows...
node _tools/desktop-smoke-windows/dist/main.js doctor
node _tools/desktop-smoke-windows/dist/main.js install --installer <setup.exe>
```

[main.ts](src/main.ts) lists each command's flags.

## Key files

- [src/main.ts](src/main.ts): the commands and flags.
- [src/tier-install.ts](src/tier-install.ts): install and links.
- [src/tier-setup.ts](src/tier-setup.ts): sandbox setup.
- [src/tier-engine.ts](src/tier-engine.ts): the engine.
- [src/doctor.ts](src/doctor.ts): machine faults and remedies.
