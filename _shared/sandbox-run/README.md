# sandbox-run

How a sandbox container is run: its names, privileges, memory limits, settings carried over, and `docker run` line.

The same definition renders the `docker run` line, the Docker Compose file and the Fly machine config. `ic` does not
import it: it runs the target image's `intentic sandbox run-command`, so each image starts with its own flags.

## Rules

- Privilege comes only from `RUNTIME_DIRECTIVES`, an allow list. Optional ones such as `--gpus=all` are tried on the
  host and dropped if it cannot do them.
- Every setting a recreate must keep is a row in `REPLAY_VARS`. A variable not listed is lost on the next update.
- A credential never appears in a Compose file, only as `${NAME}` with its value in the env file.
- Pass new facts to the run command as env vars, not flags. An older image ignores an unknown variable and refuses an
  unknown flag, which would break a rollback.
- `golden/` pins what `ic` copies (volumes, data mounts, the key mount) and the exact run line. Update both sides.
- `./compose`, `./quote` and `./slug` import no Node modules, so a browser can use them.
- `src/generated` is written by `cargo test -p intentic-ic-client`. Do not edit it.

## Key files

- [src/index.ts](src/index.ts): names, volumes, capabilities, limits and the run line.
- [src/replay.ts](src/replay.ts): what a recreate carries over.
- [src/compose.ts](src/compose.ts): the same run as a Compose file.
- [src/fly.ts](src/fly.ts): the hosted machine.
- [src/setup-progress.ts](src/setup-progress.ts): a setup's progress bar, read from `ic`'s events.
