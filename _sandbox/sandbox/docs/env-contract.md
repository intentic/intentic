# Environment contract

What the daemon reads from its environment at start, where each value comes from, and which file defines it.

```mermaid
flowchart LR
    dotenv["Repo-root .env<br/>bare dev runs"] --> config(["loadConfig"])
    env["Process env<br/>image ENV · host flow"] --> config
    argv["Command-line flags"] --> config
    netd["intentic-netd<br/>socket paths"] --> daemon["Daemon"]
    config --> daemon
    daemon -->|"log and tmux paths"| children["tmux-run · output filter<br/>intentic CLI"]
```

## The schema

[src/env.config.ts](../src/env.config.ts) is the contract: one zod schema with a comment on every field. A variable's
name is its schema path in SCREAMING_SNAKE per segment, so `google.clientId` is `GOOGLE_CLIENT_ID` and
`sandbox.publicUrl` is `SANDBOX_PUBLIC_URL`. Sources apply in order, later wins: the monorepo-root `.env` (found only
when the daemon runs from a checkout), the process environment, then command-line flags. Fields marked
`meta({ secret: true })` hold credentials.

| Group | For example |
| --- | --- |
| Roots | `WORKSPACE_ROOT`, `HISTORY_ROOT`, `AGENT_AUTH_DIR`, `SANDBOX_PROJECT_DIR` |
| Owner and sign-in | `CONNECT_TOKEN`, `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `PLATFORM_IDENTITY_KEY`, `PLATFORM_IDENTITY_KEY_PQ`, `PLATFORM_PUBLIC_KEY_PQ`, `WEB_ORIGIN` |
| Reachability | `SANDBOX_GRANT`, `INGRESS_URL`, `SANDBOX_PUBLIC_URL`, `PLATFORM_URL`, `SANDBOX_PORT` |
| Posture | `SANDBOX_PROFILE`, `SANDBOX_VM`, `SANDBOX_PREWARM`, `IDLE_STOP_MINUTES` |
| Image assets | `WEBQ_PLUGIN_DIR`, `EXTENSIONS_DIR`, `TRANSLATOR_URL` |
| Setup pairing (one token under both names since 2026-12-21) | `SYNC_PAIR_TOKEN`, `HOST_PAIR_TOKEN` |

## Who sets what

- The image bakes the asset paths and ports ([Dockerfile](../Dockerfile) `ENV` lines).
- The platform sets `PLATFORM_IDENTITY_KEY` on a hosted machine, which boots before it first announces. Every other
  sandbox learns the same key from the answer to its announce (`identityKey`) and keeps it in memory
  ([src/auth/platform/platform-identity-key.ts](../src/auth/platform/platform-identity-key.ts)), so `ic` passes nothing new.
  The same goes for its hsig/1 twin (`PLATFORM_IDENTITY_KEY_PQ`, `identityKeyPq`;
  [platform-hybrid-key.ts](../src/auth/platform/platform-hybrid-key.ts)), and a hosted machine also gets
  `PLATFORM_PUBLIC_KEY_PQ` beside `PLATFORM_PUBLIC_KEY`, for the hybrid owner ticket.
- The host's creation flow sets identity, reachability and the owner's resource asks. `REPLAY_ENV` in
  [`@intentic/sandbox-run`](../../../_shared/sandbox-run/src/index.ts) lists every variable a recreate carries over.
- `intentic-netd` sets `INTENTIC_NETD_SOCKET` and `INTENTIC_NODE_SOCKET` for the daemon it spawns, both named once
  in netd's `netd-wire` crate and read by [src/bootstrap/netd-door.ts](../src/bootstrap/netd-door.ts).
- A runner container gets `RUNNER_PARENT_URL` and `RUNNER_PAIR_TOKEN`, both or neither
  ([src/runners/runner-mode.ts](../src/runners/runner-mode.ts)).
- `ic` sets `SANDBOX_PROJECT_DIR=/work/<name>` on a project sandbox, one made for a folder on the owner's computer and
  synced into that folder rather than into `/work` itself. The daemon then makes the folder a repo of its own (its
  git dir on `/history`, nothing committed at boot), tells agents about it in the workspace's `AGENTS.md`, and names it in the `/events` hello ([src/system/project-dir.ts](../src/system/project-dir.ts)).
- _(2026-10-21)_ `SANDBOX_PROJECTS_HOST=1`, which an older `ic` set on the desktop app's one sandbox per computer that
  folders attached to, is read no more: every folder gets a project sandbox of its own. Such a sandbox boots as an
  ordinary one, its `/work/<name>` folders, their repos and `AGENTS.md` note as they were, and the
  `projects-host-leftovers` step deletes the folder registry (`/history/projects.json`) nothing reads any more.
- The setup page's Docker Compose file sets `SANDBOX_MANAGER=compose`. Such a sandbox never updates itself and offers
  `docker compose pull && docker compose up -d` on its update card instead of an `ic` swap, which would recreate the
  container behind Compose's back. `REPLAY_ENV` leaves it out: `ic` reads Compose's ownership off the container's
  `com.docker.compose.*` labels, and a swap it still makes there (an environment rebuild) sets the variable again and
  carries those labels, so Compose's next `up` keeps the replacement as its own.
- The same file sets `SANDBOX_COMPOSE_CREDENTIALS=intentic.env`: the file beside it holding the claim's credentials,
  which the service reads with `env_file:` so the folder's own `.env` stays the owner's. The daemon reports it as the
  environment's `composeCredentials`, and the rebuild card renders the file the same way; a sandbox without it (set up
  before 2026-11-23, or written by `ic sandbox compose`) interpolates them from `.env`. `ic` carries it across a swap
  with the manager.
- The daemon sets `INTENTIC_LOG_DIR`, `INTENTIC_TERMINAL_LOGS_DIR` and `INTENTIC_AGENT_TMUX` for its own children
  ([src/bootstrap/daemon-env.ts](../src/bootstrap/daemon-env.ts)).
- The nightly update drill sets `INTENTIC_FAULT` (`crash-at-boot`, `crash-after-ready`, `fail-conversion`) to make a
  build fail on purpose ([src/system/boot/fault.ts](../src/system/boot/fault.ts)); no production image sets it.

## Refusals

The daemon exits with code 78 rather than serve an unsafe posture:

- reachable (`CONNECT_TOKEN` or `SANDBOX_PUBLIC_URL` set) with no way to verify anyone, since nobody would be
  authenticated: an empty `GOOGLE_CLIENT_ID`, an empty `PLATFORM_IDENTITY_KEY`, and no platform to learn that key
  from (`PLATFORM_URL` with a connect token). A Google client id or a platform identity key, set or still to be
  learned, turns authentication on, so a sandbox of a self-hosted platform that offers only email sign-in runs
  ([src/auth/auth-enabled.ts](../src/auth/auth-enabled.ts)). Only the e2e harnesses bypass this, with
  `SANDBOX_ALLOW_UNAUTHENTICATED`;
- `SANDBOX_PROFILE=local` with a non-loopback `SANDBOX_HOST`, a connect token, a public URL or a platform URL
  (`requireLocalContract` in [src/system/boot/profile.ts](../src/system/boot/profile.ts));
- a `SANDBOX_PROJECT_DIR` that is not one folder directly under the workspace root with a name a project may take: the
  root itself, `public/` or any other name the daemon keeps for its own would put the owner's files where the daemon
  serves, seeds or keeps state (`requireProjectDir` in [src/system/project-dir.ts](../src/system/project-dir.ts));
- started without the two netd sockets.
