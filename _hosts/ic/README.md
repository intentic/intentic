# ic

The command-line tool on a computer that starts, updates, repairs and removes that computer's sandboxes.

It runs on the host, never inside a sandbox. It also gets Docker there (on Windows its own [engine](engine/README.md)),
drives Intentic OS and uninstalls intentic. Setup scripts, the desktop app and the machine agent act through it.

## Rules

- Touch a sandbox's container only through ic's verbs. Each takes the sandbox's lock and keeps one record of what runs.
- ic does not write `docker run` flags. It asks the sandbox image for its run command, so flags ship with the image.
- Destroy only on positive evidence. A Docker timeout or error means "unknown", never "gone".
- On a Windows PC, Windows and each WSL distro drive one engine. Unattended commands act only on the sandboxes their side
  keeps, or ones whose keeper has been silent for 30 minutes.
- Never delete data unattended. A clean-up moves orphans to the trash, which `ic sandbox restore` can reverse for 7 days.
- No older backup is dropped while the newest looks wrong (much smaller, or no workspace). The oldest go before one fails
  for lack of room.
- A sandbox is taken over only on a person's press, after 10 minutes' silence.
- A sandbox Docker Compose runs stays Compose's: no parked old container, and no at-rest key its file does not mount.
- Setup scripts download the newest ic, so an older machine agent may drive it. Keep old flags and `--json` shapes.
- Golden files pin what the daemon and the platform share. Change both sides together.

## At-rest key

ic makes one key per sandbox in `~/.intentic/keys/`, once. Losing it loses the sandbox's stored credentials. To change
it, run `ic sandbox connect --replace` with the new key file in `INTENTIC_AT_REST_KEY_HOST_FILE` and the old one in
`INTENTIC_AT_REST_PREVIOUS_KEY_HOST_FILE`. After a restart and a backup, run it once more with
`INTENTIC_AT_REST_DROP_PREVIOUS_KEY=1`.

## Macs

Built for macOS 14.4 or later, untried.

## Rust beside it

The desktop app takes [bounded](bounded), [docker-host](docker-host), [ic-client](ic-client) and [sway-ipc](sway-ipc) in
Rust. There `src/x.blood` has its `src/x.rs`: change both.

## Key files

- [src/main.blood](src/main.blood): commands.
- [src/sandbox/recreate.blood](src/sandbox/recreate.blood): every image swap.
- [src/sandbox/live_apply/update.blood](src/sandbox/live_apply/update.blood): a new version, put in live.
- [src/sandbox/probation.blood](src/sandbox/probation.blood): rolls a failing one back.
- [src/sandbox/backup/keep.blood](src/sandbox/backup/keep.blood): which backups stay.
- [src/sandbox/second.blood](src/sandbox/second.blood): taking a sandbox over.
- [src/sandbox/fix.blood](src/sandbox/fix.blood): `ic sandbox fix` and `doctor`.
- [src/os/hands.blood](src/os/hands.blood): agents' hands and eyes on Intentic OS.
- [src/os/past.blood](src/os/past.blood): the last five minutes of its screen.

## Commands

```sh
blood test _hosts/ic
cargo test --manifest-path _hosts/ic/Cargo.toml --workspace
bash _tools/scripts/build/build-ic.sh linux-x64
```
