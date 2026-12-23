# desktop-smoke

A bare Debian image that installs the built Linux desktop app, launches it and clicks an `intentic://` link.

It checks that the package pulls in every library it needs, that a link works with the app running or not, that the app updates itself, and that it falls back to an offline page when intentic is down.

## Rules

- The image carries no GUI libraries on purpose. Do not add one to make a test pass.
- It never reaches intentic: the app points at a stub page, with updates and analytics off.
- `FROM` must follow `_tools/ci-base`'s Debian release, since the app needs at least the glibc it was built with.
- The outage test runs only with `DESKTOP_SMOKE_OUTAGE=1`, which the nightly sets.

## Key files

- [Dockerfile](Dockerfile): the bare host.
- [smoke.sh](smoke.sh): install, launch and link.
- [update.sh](update.sh): self-update.
- [outage.sh](outage.sh): intentic down.

## Commands

Both need only Docker.

```sh
bash _tools/scripts/desktop/verify-desktop-install.sh
bash _tools/scripts/desktop/verify-desktop-update.sh
```
