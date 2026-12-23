# ic

The command-line tool on a computer that starts, updates, repairs and removes that computer's sandboxes.

It runs on the host, never inside a sandbox. It also gets Docker there (on Windows its own engine, see
[engine](engine/README.md)), drives Intentic OS (`ic os`) and takes intentic off a computer (`ic uninstall`). The setup
scripts, the desktop app and the machine agent all act on sandboxes through it. `ic --help` lists the commands.

## Rules

- Touch a sandbox's container only through ic's verbs. Each takes the sandbox's lock and keeps one record of what runs.
- ic does not write `docker run` flags. It asks the sandbox image for its run command, so flags ship with the image.
- Destroy only on positive evidence. A Docker timeout or error means "unknown", never "gone".
- On a Windows PC, Windows and each WSL distro drive one engine. Unattended commands act only on the sandboxes their side
  keeps, or ones whose keeper has been silent for 30 minutes.
- Never delete data unattended. A clean-up moves orphans to the trash, which `ic sandbox restore` can reverse for 7 days.
- A sandbox Docker Compose runs stays Compose's: no parked old container, and no at-rest key the Compose file does not
  mount.
- Setup scripts download the newest ic each run, so an older machine agent may be driving it. Keep old flags and
  `--json` shapes working.
- Files shared with the daemon and the platform are pinned by golden files. Change both sides together.

## At-rest key

ic makes one key per sandbox in `~/.intentic/keys/`, outside the sandbox, and never makes it again. Losing it loses the
sandbox's stored credentials. To change it, run `ic sandbox connect --replace` with the new key file in
`INTENTIC_AT_REST_KEY_HOST_FILE` and the old one in `INTENTIC_AT_REST_PREVIOUS_KEY_HOST_FILE`. After a restart and a
backup, run it once more with `INTENTIC_AT_REST_DROP_PREVIOUS_KEY=1`.

## Key files

- [src/main.rs](src/main.rs): every command and flag, with its help text.
- [src/sandbox/recreate.rs](src/sandbox/recreate.rs): every image swap (update, rollback, rebuild, reshape).
- [src/sandbox/probation.rs](src/sandbox/probation.rs): rolls a failing new version back.
- [src/sandbox/fix/mod.rs](src/sandbox/fix/mod.rs): `ic sandbox fix` and `doctor`.
- [src/sandbox/side.rs](src/sandbox/side.rs): which side of a computer keeps a sandbox.
- [src/sandbox/egress/](src/sandbox/egress): what a sandbox may reach on the networks around its host.

## Commands

```sh
cargo test --manifest-path _hosts/ic/Cargo.toml --workspace
bash _tools/scripts/build/build-ic.sh linux-x64
```
