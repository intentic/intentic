# api-contract

The contracts the platform api is written against: the editor's oRPC contract, and the table of plain routes machines call on it.

```mermaid
flowchart LR
    web["Editor<br/>apiClient"] -- "HTTP under /rpc" --> contract(["apiContract"])
    demo["Demo build<br/>typed fixtures"] -.-> contract
    contract --> api["Platform api<br/>implement(apiContract)"]
    machines["Daemon · ic · edge"] -- "PLATFORM_INGRESS<br/>plain routes" --> api
```

- Both ends are typed from the same `apiContract`: the browser's `OpenAPILink` client in `_editor/web` and the
  per-domain handlers in `_platform/api`, mounted under `API_BASE_PATH` (`/rpc`). It covers accounts, the sandbox
  registry, invites, hosted plans, push relay, wallet, admin reads and API tokens.
- `org.setPolicy` accepts access profiles and a turn ceiling from the shared schemas. Profile ids must be unique.
- `org.removeMember` returns the updated organisation, or `null` when the caller removed themselves. That success
  closes their organisation console; fetching its detail again would require the membership they just left.
- `hostedOffer.startJourney` advertises the cloud entry protocol: `sandbox.create` accepts an optional UUID
  `requestId`, scoped to the owner for idempotency; offer and provisioning accept an optional hosted `tier`; checkout
  accepts the fixed return destination `/start/hosted`. These are additive fields. An older platform does not advertise
  the protocol, so a newer cloud entry explains that an update is needed rather than charging for an ignored tier.
- `hostedPlan` sells one plan per cloud sandbox (2026-11-26). `changePlan` puts a sandbox on Free, Standard or Max
  (up now and prorated, down at renewal); `reserve` and `release` add a plan for a sandbox about to be made and end one
  no sandbox is on; `checkout` takes the `sandboxId` a first plan is for. A machine in the plan state carries `paid`,
  a waiting `change` and its latest unfinished `migration`; the account carries `openSeats` and `freeLeft`. All of them
  are optional, so an editor newer than its platform falls back to reading slots. `setSlots` and `changeTier`, the
  earlier buy-then-move form, stay on the wire for older editors.
- `src/ingress/` is the other contract: `PLATFORM_INGRESS`, every route a machine calls outside `/rpc` (the daemon's
  announce, boot report, daily usage summary and wallet calls, `ic`'s setup claim and host report, the edge's
  reachability lookup), each with its method, path, credential and body and answer schemas. The platform registers
  handlers under it and the daemon calls it by route name, importing `@intentic/api-contract/ingress` alone. A route
  table rather than oRPC: the paths sit at the root, are called by machines of every release, take header credentials,
  one takes a form and answers text, two stream an upstream's bytes, and every refusal is `{ "error": … }`, which
  older daemons and `ic` already read. A request field is added optional, and a label a machine sends about itself is
  dropped when it does not parse rather than refusing the call. Its test pins the old body shapes, and the Rust and
  shell callers' spellings of the paths and of `CONNECT_TOKEN_HEADER`. `presentationDigest` (WebCrypto, so the editor
  can import the entry point) is the one rule both the platform's announce answer and the daemon's copy of a sandbox's
  name and logo are digested by.
- `wakeAlarm` is the hosted daemon's durable sleep promise: `POST /sandbox/wake-alarm`, authenticated by its connect
  token, takes `{ at: <epoch milliseconds> }` or `{ at: null }` to cancel, with an optional `personAt` (the last moment
  a person was there since that boot), and answers `{ ok: true }` after storage. A daemon with something due requires
  that acknowledgement before it sleeps, so an older or unreachable platform leaves it awake; one with nothing due
  sleeps whatever the answer. (2026-10-18: accepting sleep before a platform alarm exists could strand a distant
  scheduled message or automation.) Since 2026-11-27 it also carries `doors`, the wake doors the daemon sleeps with
  (`wake-schemas.ts`: a path prefix and the SHA-256 of a secret per door; a list that does not parse is dropped, not
  refused), and may answer `requestWake: true` to the first word of a boot a request started.
- `requestWake` is the edge's ask, under the platform token: `POST /api/ingress/wake` with a sandbox id, a request's
  path and the digests of the values it carries, answered `{ waking, listening, retryAfter? }` at once. An older
  platform answers 404, which the edge reads as no.
- A sandbox summary's `sleep` says a sandbox on its owner's own machine is asleep, on every role's row: `heardAt`, when
  that machine last said anything about it (its sleep report, or an ask for wakes), and `wakeable`, whether that was
  within `SLEEP_CHECK_FRESH_MS`, judged on the platform's clock. Null while awake and for a hosted sandbox, whose
  `hosted.state` says the same. Without it, a sleeping sandbox and a broken one look the same to anyone but its owner.
- `modelCatalog` is public browsing metadata at `GET /api/model-catalog`: integration-specific model IDs and labels,
  with the time each source was successfully verified. It grants no account access. The editor drops snapshots a week
  old and reads connected accounts' catalogs separately. Refresh and expiry constants live in `src/model-catalog.ts`.
- `src/schemas.ts` holds the platform's own shapes: users, hosted plans, invites, tokens; `src/admin.ts` the admin reads. It
  re-exports nothing of the daemon's: a daemon wire shape is imported from `@intentic/sandbox-contract`, so which
  contract a type belongs to is read off its import. A platform shape may still be built from a daemon one (a member's
  `GrantedTier`, a push's `PushNotification`).
- A field the platform adds is optional on both sides, so an older editor and an older platform keep talking to a newer
  one. A capability the editor acts on is announced rather than inferred: `hostedOffer.projects` says the platform
  reads `hostedProvision`'s `project` (a folder name held to sandbox-contract's `isProjectDirName`), and an editor
  that does not see it keeps a project on the reader's own computer.
- Nothing between the editor and a sandbox travels over it: the editor talks to the daemon directly over
  `sandbox-contract`. A name means one thing across the two: the platform's minted ticket is `MintedOwnerTicket`
  (sandbox-contract's `OwnerTicket` is the claim a daemon decodes), and its sandbox domain is
  `sandboxRegistryContract`.

## Key files

- [src/index.ts](src/index.ts) — `apiContract`: every platform route, grouped by domain, with who may call it.
- [src/schemas.ts](src/schemas.ts) — platform schemas and limits such as `SANDBOX_RECOVERY_DAYS`.
- [src/admin.ts](src/admin.ts) — the operator's admin reads (overview, funnel, attention, costs, users, trends).
- [src/ingress/routes.ts](src/ingress/routes.ts) — `PLATFORM_INGRESS`: every route a machine calls, and what proves the caller.
- [../../_platform/api/src/router.ts](../../_platform/api/src/router.ts) — where the per-domain handlers are assembled into the contract's shape.
- [../../_editor/web/src/lib/useApi.ts](../../_editor/web/src/lib/useApi.ts) — the single typed client the editor uses.

Hosted sandbox summaries carry an optional machine `state` (awake, asleep, starting, down or unknown). Its absence on an older platform means unknown; only the daemon’s answer proves reachability.
