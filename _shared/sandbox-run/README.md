# sandbox-run

The sandbox container's run contract: names, privileges, resource caps, the env a recreate replays, and the `docker run` line and Fly Machine config built from them.

```mermaid
flowchart LR
    ic["ic"] -- "runs the new image's<br/>run-command" --> cli["intentic sandbox<br/>run-command"]
    cli --> run(["sandbox-run"])
    providers["SSH host provider"] --> run
    hosted["Platform api<br/>hosted machines"] --> run
    run -- "docker run argv" --> docker["Docker engine"]
    run -- "flyMachineConfig" --> fly["Fly Machine"]
    run -- "compose.yaml + .env" --> compose["Docker Compose<br/>(setup page, ic sandbox compose)"]
```

- One definition for every way a sandbox starts. TypeScript callers import it, so drift is a compile error. `ic`
  runs the target image's own `intentic sandbox run-command` and executes the line it prints, so each image starts
  with its own flags.
- Privilege arrives only through `RUNTIME_DIRECTIVES`, an allowlist read from an overlay's `# intentic:runtime` lines
  and the owner's `SANDBOX_RUNTIME`. An `OPTIONAL_DIRECTIVES` entry such as `--gpus=all` is probed on the host and
  dropped when the host cannot honour it. A run granted `--cap-add=NET_ADMIN` (a VPN or an exit tunnel) is also
  created with `TUNNEL_SYSCTLS` (`net.ipv4.tcp_mtu_probing=1`): `/proc/sys` is read-only in an unprivileged
  container, so the daemon cannot turn TCP's MTU black-hole detection on itself once it runs.
- `REPLAY_VARS` is what a recreate carries over: one row per variable, with the role it plays (layout, platform,
  identity, machine, choice, purpose) and whether it is a credential. A move to another machine keeps every role but
  `machine`. A copy keeps neither `identity` nor `machine`. `REPLAY_ENV` and `REPLAY_SECRET_ENV` are derived from
  it. `parseNulEnv` reads the values NUL-framed because one can be a multi-line private key. The table includes the
  paths of optional mounted at-rest keys, never their contents.
- `SANDBOX_BASE_DIGEST` is the registry digest of the base an image was built on. `ic` reads it off the machine
  (identity.rs `base_digest`) and hands it to the run command as an env var on the probe, not a flag: an older
  image's run command ignores an env var it does not know but refuses an unknown flag, so a rollback onto one still
  runs. The container is stamped with it, and the daemon's `sandbox.toml` names its base as `<tag>@<digest>`. It is
  never replayed, because the next run may be on another base.
- `sandboxRunSpec` is the run as data, before any dialect spells it, and it is rendered twice. `sandboxRunArgv` is the
  `docker run` line, held byte for byte by `golden/run-argv.json` to what the emitter wrote before the spec existed.
  `./compose` (`sandboxCompose`) is the same run as a Compose service, with what only Compose needs beside it: the
  approved overlay recipe, which Compose builds on `up` (`build.dockerfile_inline`, comments dropped, heredocs kept
  whole, `$` doubled), the at-rest key's host path, the HOST_* side stamps, and whether the storage already exists
  (`external: true`). A credential (`REPLAY_SECRET_ENV`) is only ever `${NAME:?…}` in the file; its value comes back
  in `env` for the `.env` beside it (`composeEnvFile`). `setupComposeFile` is a new sandbox's file, which the setup
  page, the docs quickstart and the Environment card's Compose rebuild all render. Its credentials are in
  `COMPOSE_CREDENTIALS_FILE` (`intentic.env`), which the service reads with `env_file:` (`credentialsFile`), and the
  container is stamped `COMPOSE_CREDENTIALS_ENV` so a rebuild renders it the same way; `dotEnv` renders a folder set up
  before that, whose credentials `.env` interpolates. (2026-11-23) The setup claim was `curl … > .env` in the owner's
  project folder, which truncated the project's own settings before curl ran. Appending to `.env` was rejected too: a
  second claim would add a second set of keys, and the owner's file would still be rewritten by a command. The CLI prints it as
  `run-command --format compose`, which `ic sandbox compose` asks the image for. It imports no Node, so a browser
  takes it. `golden/compose-*.yaml` hold each case of `src/run-cases.testing.ts`.
  (2026-11-11) Three hand copies of the Compose file (the setup page's, the quickstart's, the rebuild card's snippet)
  had each missed the key bind, the overlay build, the stop grace, the caps, the directive stamps and the side stamps;
  a sandbox moved to Compose by hand needed all of them.
- `AT_REST_KEY_MOUNT` and `AT_REST_KEY_ENV` are where the daemon reads its at-rest key; ic's `at_rest.rs` holds its
  copies to `golden/at-rest.json`.
- `localDaemonPort` derives a sandbox's host loopback port from its id, so a recreate lands on the same port and the
  editor and machine agent compute it without being told.
- `SANDBOX_VOLUMES` lists a sandbox's storage: the workspace, `/history` and the sandbox's own Docker engine. The run
  line and the editor's compose file both mount each one, and a swap in `ic` must carry each over unchanged; ic's copy (`storage.rs`) is held to
  `golden/volumes.json`. A volume an environment bundle does not walk says why (`unbundled`), and the bundle's report
  repeats it.
- `DATA_MOUNTS`, derived from the volumes plus the optional `/agent-auth`, names where the daemon's converted files
  live and the state planner's flag for each. The update pre-flight in `ic` mounts exactly these, read-only, and its
  copy is held to `golden/data-mounts.json`.
- `./quote` holds the shell, SQL and env-file quoters the daemon, providers, CLI and editor share. It imports
  nothing, so a browser bundle can take it. `powershellQuote` doubles all five characters PowerShell reads as a
  single quote (`'` and the typographic `‘ ’ ‚ ‛`), not only the ASCII one.
- `./slug` reads a sandbox's names back: the slug off a container name (`sandboxSlugOf`, which never guesses from a
  name that is not a sandbox's), off a daemon's address (`slugOfDaemonUrl`, guarded and lowercased, undefined rather
  than a throw), and the 12-hex id off a connect token through Web Crypto (`sandboxIdOfToken`, the browser's twin of
  the contract's `sandboxIdFromToken`). It imports nothing, so the editor takes it without the run emitter.
- `./ic-events` is what `ic` says to a program (`INTENTIC_EVENTS=1`): the event types, generated from ic-client's Rust
  ones into `src/generated`, and the one reader of its lines (`icLine`, `eventOf`), which also understands the plain
  lines of the install scripts and of an `ic` from before events.
- `./setup-progress` reads a sandbox's setup off those events: the plan of phases weighed in seconds (`setupSteps`),
  the steps that move a cursor down it, ic's byte readings and docker's layers for the pull, and the bar and the time
  left they make (`advance`, `tick`, `remainingMsOf`). It holds no
  words, so the desktop app's install screen (its `setupPlan.ts`) and the web's "Set it up on <machine>" press
  (`features/setup/progress/`) each name the steps in their own catalog and draw the same run the same way. The plan
  itself is generated from ic-client's `plan.rs`, which ic and the desktop app's `setup_progress.rs` use.
- `flyMachineConfig` declares no Fly service or check: a hosted machine is reached only down the tunnel its daemon
  dials to the edge, like every other sandbox, so nothing on Fly routes to it.

## Key files

- [src/index.ts](src/index.ts) — names, volumes, capabilities, caps, directives, `sandboxRunSpec` and `sandboxRunArgv`.
- [src/compose.ts](src/compose.ts) — the same run as a Compose file and its `.env`.
- [src/fly.ts](src/fly.ts) — the hosted flavour: `flyMachineConfig` and the single-volume layout.
- [src/quote.ts](src/quote.ts) — quoters to compose outward, one per parser a value crosses.
- [src/slug.ts](src/slug.ts) — a sandbox's slug and id read back off a container name, an address or a token.
- [src/ic-events.ts](src/ic-events.ts) — what `ic` tells a program, and the one reader of its lines.
- [src/setup-progress.ts](src/setup-progress.ts) — a setup's progress read off its events.
- `src/generated` — ic-client's types and setup plans, written by `cargo test -p intentic-ic-client`.

GPU preflight uses `gpuProbeArgv` to exercise an actual Docker `--gpus=all` device request with an image already on the host. `gpuProbePassed` requires a physical GPU listing; a registered NVIDIA runtime or CDI setting alone is insufficient. Fly machines stamp GPU access as unsupported.
