# api

The platform's HTTP server (`@intentic/api`): sign-in, the registry of sandboxes and their addresses, hosted Fly machines, the hosted plan, the agent wallet and the encrypted copies behind shared links.

[Tracing](src/tracing/setup.ts) starts only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. OpenTelemetry SDK 3 is configured through `NodeSDK`
to retain standard `OTEL_*` sampler, span-limit and batch settings. Hono supplies the HTTP spans; automatic
instrumentation, resource detection, log export and metric export are disabled. Shutdown flushes queued spans.

Cloud entry (`/start/hosted` in the editor) is advertised by `hostedOffer.startJourney`. An optional create UUID reuses
one owner-scoped sandbox identity across retries, including a lost response. Offer and provisioning accept a selected
paid tier and check its own allocations, independently of the free machine. Checkout can return to this fixed cloud
entry before the account has a working sandbox; ordinary Billing checkout retains its previous return destination.

```mermaid
flowchart LR
    spa["web SPA"] -- "/rpc · /api/auth" --> api(["api"])
    daemon["Sandbox daemon"] -- "claim · announce" --> api
    host["ic sandbox fix<br/>on the owner's machine"] -- "/host-report" --> api
    ingress["ingress"] -- "/api/reachability/:id" --> api
    stripe["Stripe"] -- "webhook" --> api
    api --> db[("Postgres")]
    api --> fly["Fly Machines API"]
    api --> cf["Cloudflare DNS<br/>loopback certs"]
```

- Two contracts, both in `@intentic/api-contract`. The editor calls oRPC procedures under `/rpc`; machines (the daemon,
  `ic`, the edge, a builder) call the plain routes of `PLATFORM_INGRESS`, its ingress table,
  which `src/ingress.ts` registers handlers under. A handler reads its body through the route's schema and refuses with
  `{ "error": … }` and the route's status. (2026-10-05) These routes used to be hand-written here and in the daemon, and
  the boot report kept only the fields a handler listed, so `retrying` and `drift` never reached the editor.
- A registry, never a relay: a daemon announces the address it answers on, and the browser talks to it directly.
  The api stores who owns which sandbox and where it answers; traffic between browser and sandbox never passes
  through it.
- Sign-in is Better Auth (`src/auth.ts`, `src/sign-in.ts`): Google, or a six-digit code mailed to the address (its
  emailOTP plugin, sent through Resend like every other mail here). One email carries one code, offered two ways:
  typed in, or a link to `app.intentic.dev/login/confirm?…` whose page needs a Confirm press, so a mail scanner that
  only opens links cannot spend it. The link carries on to where the code was asked for (`returnTo`, an invite or a
  desktop app's sign-in), which the editor names on the send request's query and which is written only when it is a
  path on the editor's own origin (`returnPath`, sandbox-contract's app-routes, the editor's rule too). Codes are stored hashed, expire after 10 minutes and allow 5 attempts. An address
  is sent at most one code a minute and five an hour, counted in `SignInCodeAllowance` under a hash of the address,
  beside Better Auth's limit per IP address (kept in each replica's memory). The per-address limit is decided in a gate
  ahead of Better Auth's send endpoint (`signInCodeGate`), before a code is minted: (2026-11-21) that endpoint stores the
  new code before it asks for the mail, so a send skipped for the limit used to leave the earlier mail's code dead with
  no new one sent. The form answers the same whether a code went out or not, and
  `HOSTED_CANARY_EMAIL` is never sent one. Accounts are linked by address with Google trusted: a code for an address
  that already has an account enters that account, and Google can be linked to an account made by email.
  `SIGN_IN_EMAIL` switches codes on (the default). In production they stay off while `EMAIL_API_KEY` or `EMAIL_FROM` is
  unset. In development the mail's link, code included, goes to the log instead. The login page reads
  `me.signInOptions` and offers only what is on (Google needs `GOOGLE_CLIENT_ID`). (2026-10-12) Better Auth's
  magicLink plugin was rejected: its verify step is a GET, so a scanner opening the link would use it up.
- One browser can be signed in to up to five accounts at once (`MAX_DEVICE_ACCOUNTS`), say a company address and a
  personal one. Better Auth's multiSession plugin keeps a signed cookie per account beside the active one, and the
  editor lists, switches and revokes through it. With it on, `/sign-out` ends every account in the browser; the editor
  revokes one at a time when only the current one should go. `src/device-sessions.ts` adds two things. A session made
  before the plugin is listed at its next session check, so adding a second account never drops the first. And because
  the cookie belongs to the browser rather than to one tab, a page names the account it is showing in
  `x-intentic-account` on every call that changes something. A call meant for any other account (or for nobody) is
  refused with 409 `ACCOUNT_CHANGED` before it runs, on Better Auth's account routes and on `/rpc`. Every `/rpc` answer
  carries the same header naming the account it answered as, so a page drops an answer meant for someone else.
  Sign-ins, the session check and the switch itself are exempt. A sixth sign-in still signs in, but it is listed
  nowhere, so the editor stops offering "Add another account" at five.
- A cookie-bearing write is served only from the editor's origin (`WEB_ORIGIN`) or the API's own (`src/http/cross-site-guard.ts`).
  The session cookie is `SameSite=Lax`, but every sandbox page lives under the ingress zone (`*.sbx.intentic.dev`), the
  same site as the API, so a sandbox's page could otherwise post to `/rpc` or `/api/repair/turn` with the reader's cookie
  attached. The guard reads `Origin`, or `Sec-Fetch-Site` when there is no Origin, and refuses with 403 `FORBIDDEN`. A
  request with neither header passes: that is the desktop app or the mobile core sending the cookie itself. It leaves
  out Better Auth's `/api/auth/**` (its own origin check refuses a cookie-bearing write from outside `trustedOrigins`),
  every `PLATFORM_INGRESS` route (authorized by a token, code or key the request carries) and Stripe's webhook. The
  cookie itself is host-only (no `Domain`), named `__Secure-better-auth.session_token`. (2026-11-24) `__Host-` was
  considered and not taken: Better Auth can be made to emit it, but the mobile core matches the `__Secure-` name exactly,
  so it waits for a client release that accepts both. Listing `sbx.intentic.dev` on the Public Suffix List would make
  every sandbox its own site, which is the lasting fix for both the cookie and the guard.
- `sandbox.identityAssertion` mints the platform's identity assertion: its signed word that the caller controls their
  address, for one sandbox they own or accepted an invitation to, valid for two minutes
  ([identity-assertion.ts](../../_shared/sandbox-contract/src/policy/identity-assertion.ts),
  `src/sandbox/identity-assertion.ts`). The editor asks for one only for an account that signs in by email, and a
  Google account spends its Google ID token. The claim names how the address was confirmed (`google` when a Google account is
  linked, `email` otherwise). The route answers FORBIDDEN for an address not yet confirmed, and NOT_FOUND where email
  sign-in is off or the caller is not in the sandbox. The key is an Ed25519 private key (PKCS8 PEM) of its own, never
  `INGRESS_SIGNING_KEY`, so neither can stand in for the other: `IDENTITY_SIGNING_KEY` when set, otherwise one derived
  from `BETTER_AUTH_SECRET` with HKDF and a fixed label (`src/sign-in.ts`). (2026-10-26: production ran without the
  variable, and every invited member who signed in by code met "try again in a moment" on every press. Deriving it
  means a platform can no longer let people sign in by email and then turn them away from their sandboxes. A derived
  key rotates with `BETTER_AUTH_SECRET`.) Every accepted announce carries its
  public half (`identityKey`, derived from the private key), which is how a daemon on its owner's machine learns it,
  and a hosted machine also gets it in its environment as `PLATFORM_IDENTITY_KEY`. Whether an assertion opens anything
  is the daemon's decision ([topology.md](../../docs/architecture/topology.md#trust-model)).
- (2026-12-01) Every token the platform signs has a hybrid version beside its Ed25519 one, signed with hsig/1 (Ed25519
  and ML-DSA-87) over the same payload under a domain per kind
  ([hybrid-token.ts](../../_shared/sandbox-contract/src/policy/platform-tokens/hybrid-token.ts)): the assertion `pa2` and the sandbox
  pass `sp2` with the identity key's twin, the grant `ig2`, the owner ticket `ot2` and the adoption ticket `at2` with
  the ingress key's. Each twin is `IDENTITY_SIGNING_KEY_PQ` or `INGRESS_SIGNING_KEY_PQ` (a 64-byte seed in base64url)
  when set, otherwise derived with HKDF from `BETTER_AUTH_SECRET` or `INGRESS_SIGNING_KEY` under a label of its own
  (`src/token-signing/hybrid-keys.ts`); a seed that is not 64 bytes stops the api at boot. `pnpm --filter @intentic/api pq-keys`
  prints both public halves (`--new` a fresh seed). Who is handed which (`src/token-signing/platform-tokens.ts`): a daemon's
  announce names the version-2 tokens it verifies (`tokens`), which its row keeps (`daemonTokens`), and the platform
  mints `pa2`, `sp2` and `ot2` to a daemon that named them, the classical ones to every other. Every announce is
  answered with the identity twin's public half (`identityKeyPq`), and a hosted machine gets both twins' in its env
  (`PLATFORM_IDENTITY_KEY_PQ`, `PLATFORM_PUBLIC_KEY_PQ`). `ig2` waits for the edge (`src/sandbox/edge-grants.ts`, asked
  at boot and every ten minutes): it is minted only once the edge's `/health` lists `ig2` under `grants` with a
  `grantKeyPq` equal to the SHA-256 of this platform's own hybrid ingress key, so a mistyped key on the edge leaves the
  platform minting `ig1` rather than grants nobody accepts. `at2` is minted always, since only this platform reads it,
  and `at1` is still read for the ten minutes one may live. Every grant and ticket this platform checks is read in
  either version. `src/sandbox/edge-transports.ts` reads the same `/health` for its transports, on its own clock.
- The desktop handoff (`src/desktop`) carries a Google ID token for a Google account and none for an email account,
  whose webview asks for identity assertions with the session the one-time token gives it. The app finds a parked
  hand-off its deep link never brought by asking `desktop.pending` with its verifier (sessionless; it returns only the
  row's id, which `redeem` still needs that verifier to spend).
- The free hosted machine and the Repair agent need a Google sign-in linked to the account
  (`src/sandbox/hosted/abuse/free-lane.ts`). `hostedOffer` answers `needsGoogle` to an email-only account with no open paid
  plan, and a refused call carries the reason `google-required`, so the editor can offer linking Google, buying a plan,
  or running the sandbox on the reader's own computer. An email-only account that pays for a plan no sandbox is on yet
  has its machine built straight onto that plan's tier, never the free one, and none of the free lane's limits apply.
- Every cloud sandbox has a plan (`src/sandbox/hosted/plan/plan-change.ts`, the rules; `plan-ledger.ts`, the writes;
  `hosted-plan-changes.ts`, the resizes and the job that applies due changes every ten minutes). `hostedPlan.changePlan`
  moves one sandbox between Free and the paid tiers: up now and prorated, down at the renewal date. `checkout` names the
  sandbox a first plan is for, and its completed webhook puts the plan on it. `reserve` and `release` add a plan for a
  sandbox about to be made and end one no sandbox is on. `setSlots` and `changeTier`, the earlier two-step form, stay
  for older editors. `HOSTED_PLAN_STRIPE_PORTAL_CONFIGURATION` names the customer portal configuration Billing opens;
  make it one with subscription cancel and update switched off, since a change made there bypasses every sandbox.
  A resize or a move meters the machine it starts the way a wake does (`migrate/hosted-migrate.ts`): a resize from
  the start, a move from the swap to the new machine, and a rollback from the original's restart. (2026-12-17) A
  sleeping machine that a downgrade started used to run unbilled until it stopped itself, which also hid it from the
  meter's stop for spent hours or a suspension.
- `ADMIN_EMAILS` opens the operator panel only to a verified address with a Google account linked, unless
  `ADMIN_SIGN_IN=any` (the default is `google`), so a mailed code alone never reaches `/admin`.
- Product analytics of its own (`src/usage/`, 2026-12-15), into the PostHog project `POSTHOG_KEY` names and nowhere
  without one. `POST /sandbox/usage` takes a sandbox's daily usage summary (api-contract `usage-schemas.ts`: counts keyed
  by names Intentic defines, sent only while the sandbox's `productAnalytics` is on) and forwards it as one
  `sandbox_usage_daily` event under a keyed hash of the sandbox's row id, never an address, stamped `internal: true` when its owner
  is one of the team's accounts (below; left unset otherwise, since the project's test-account filter keeps events whose
  `internal` is not set), `hosted` and the daemon's version, with the lists a dashboard breaks a day down by
  (`extensions_called`, `skills_loaded`, and `extension_calls.<id>` per first-party extension). Without a key it answers ok and drops it; a
  capture PostHog refuses is answered 502, which the sandbox sends again. The daily sweep sends `platform_daily` once per
  rolled-up day: accounts active in the last 24 hours and 7 days (a session created or refreshed), new accounts, all
  accounts and sandboxes that checked in, each also `_external` (without the team's accounts), as the denominator for the
  people the browser analytics never see. Neither event creates a PostHog person or looks up an address.
- The team's own accounts (`src/me/internal-accounts.ts`): every `ADMIN_EMAILS` address, `HOSTED_CANARY_EMAIL`, and
  `TELEMETRY_INTERNAL_ACCOUNTS`, a comma-separated list of further addresses (`qa@example.com`) and whole domains
  (`@example.com`, matched exactly, never a subdomain) for test accounts. `me.get` answers the caller's own
  `internal: true|false`, never the list, and the editor tags that account's analytics `internal: true`.
  `admin.funnel` leaves these accounts out of every figure, says how many it left out (`internalAccounts`), keeps the
  stages with them in (`unfiltered`), and splits connected, first turn and active by lane (`lanes.hosted`,
  `lanes.ownMachine`: a sandbox is hosted while its machine row stands, or after collection by its provision's app
  name). (2026-11-26) Activation is a person's first finished turn (`firstTurn`): `Sandbox.firstTurnAt`, written once
  from the first announce whose daemon names one and never dated after it (`src/sandbox/announce/announce-row.ts`), read only on
  a sandbox that announced, and `activeLast7` is a sandbox past its first turn that announced in the week, so every
  stage still holds the next. `toFirstTurn` is the median from sign-up to it, over accounts that signed up in the last
  30 days, beside `activation`, the time to connect. (2026-11-23) The funnel answers no "came back on a later day":
  the platform keeps no visit history (a session's `updatedAt` moves while a tab is merely open, and an expired session
  is deleted), so returns are read from product analytics instead.
- Reachability is a signed grant. The api holds the Ed25519 private key (`INGRESS_SIGNING_KEY`) and its hybrid twin, the
  edge holds only the public halves, and a deletion record revokes it (`src/sandbox/reachability.ts`). A trigger on `sandbox` records
  the tunnel id of every deleted row and every rotated token (`SandboxTombstone`), and `GET /api/reachability/:id`
  answers 404 for those alone, with `{ "error": "deleted sandbox", "deleted": true }`; an id with neither a row nor a
  record answers 200 with `known: false`. (2026-10-02) Deleting the row used to be the revocation, which made a database
  that forgot a sandbox (a restore, a wrong `DATABASE_URL`) take every sandbox off the edge within a minute.
  (2026-11-09) The edge refuses a tunnel only on that body, said twice some 30 s apart, never on a bare 404, which
  something in front of the api answers too.
- When the platform forgets ([platform.md](../../docs/architecture/platform.md#when-the-platform-forgets),
  `src/sandbox/recovery.ts`): every database carries a random identity (`platform_identity`), logged at boot and served
  at `GET /api/identity`. Set `DATABASE_EXPECTED_IDENTITY` and the api refuses to start on any other, before a reaper
  can read a foreign database as orphans; running, it exits if the identity under it changes. An announce for a token
  with no row answers 410 when its id has a deletion record and 404 otherwise, which the daemon keeps retrying. The
  owner gets the row back by adoption: `sandbox.lookup` tells the editor which remembered ids are unknown here,
  `sandbox.adoptionTicket` mints a ten-minute ticket for one, and the daemon spends it at `POST /sandbox/adopt` with the
  grant this platform signed for its token. A deleted sandbox is never adopted.
- A hosted machine is reached only down the tunnel it dials to the edge, with the grant and edge address
  `hostedMachineConfig` puts in its environment; it declares no Fly service, so nothing on Fly routes to it. One that
  dials nothing (stopped, booting) answers the edge's `no-tunnel` verdict, and the editor's wake starts it, re-applying
  its config first when the grant or address is missing or stale (`wakeHosted`). A machine configured while it still
  declared the old replay front door keeps that service until its next config apply, which drops it; it is inert until
  then, since the app has no public address and the edge replays nothing. `GET /api/reachability/:id` answers
  `{ ok, lane }` with no app name: today's edge reads only the status, and `lane` stays for an edge build from before
  replay went, which replays anything not named `tunnel`.
- The hosted lane is one Fly app, machine and volume per sandbox, named `<HOSTED_APP_PREFIX>-<id>`. The background
  jobs started in `src/main.ts` (warm pool, meter, abuse watch, builds, health) take a Postgres advisory lock per run
  (`src/jobs-lock.ts`), so two replicas never double-bill or double-provision.
- A hosted daemon saves its earliest promised wake through connect-token-authenticated `POST /sandbox/wake-alarm`
  before idle-stop; `at: null` cancels it. `Sandbox.scheduledWakeAt` and `scheduledWakeRetryAt` survive api restarts.
  The alarm sweep (`src/sandbox/hosted/wake/hosted-wake-alarm.ts`) runs every 15 seconds and starts machines two
  minutes before their deadline. Each attempt claims the unchanged deadline before starting:
  - a start that worked waits ten minutes for the booted daemon to retract the alarm;
  - a start that failed retries after a minute, backing off with how overdue the deadline is, up to half an hour;
  - a suspension, spent hours or a machine that is gone drops the alarm, and so does a deadline a day overdue. The
    scheduler's catch-up fires the missed work at the next start.

  Alarms never tried are swept first, so failing rows cannot hold fresh ones back. Browser and alarm wakes share
  `wakeHostedSandbox` (the owner's standing, hours, state gate and metering), but only a person's wake withdraws an idle
  notice. A platform with hosted waking disabled refuses new alarms with 503, so a daemon cannot sleep on an
  acknowledgement it cannot honour. (2026-10-18: relying on the next browser visit for distant bookings and crons was
  rejected. The database owns the alarm; the sleeping machine owns the scheduled work and delivers it through its
  existing schedulers after wake. Retrying every refusal every minute was rejected too: spent hours never answer it.)
- A request may wake a hosted machine too (2026-11-27, `src/sandbox/hosted/wake/hosted-request-wake.ts`). The daemon's
  alarm carries its wake doors, each a public path prefix and the SHA-256 of a secret the request carries
  (`Sandbox.wakeDoors`, replaced at every sleep, cleared by the boot's retraction). The edge, missing a tunnel for a
  plain request, asks `POST /api/ingress/wake` under the platform token with the sandbox's id, the request's path and
  the digests of what it carries, and is answered at once: `waking` (with `retryAfter`, 60 seconds) when a door
  matched and a start is under way, else nothing changed. A matched request starts the machine through
  `wakeHostedSandbox` with cause `request`, unawaited: the owner's standing, hours, the state gate and metering, and
  never a person, so `personSeenAt` does not move and no idle notice is withdrawn. One start while one boots
  (`requestWakeAt`, cleared by the daemon's first word or after ten minutes) and 48 a UTC day
  (`requestWakeCount` on `requestWakeDay`) bound a leaked door; a start that failed frees the boot slot but keeps its
  count. The daemon's first word after such a start is answered `requestWake: true`, which graces that boot like an
  alarm's.
- A Discord mention may wake one, for a connection whose owner opted in on the card (2026-11-27,
  `src/sandbox/hosted/sleep-watch/`). As the machine goes to sleep the daemon hands over each such bot's token
  (`POST /sandbox/sleep-watch`), kept encrypted with `SECRETS_KEY` in `SleepWatch`, four an account. One replica runs
  the watcher under `holdExclusive` (`JOB_SLEEP_WATCH`, the advisory lock held for the watcher's life): twenty seconds
  after the hand-over it holds each bot's gateway connection (`discord-watch.ts`, plain WebSocket, no privileged
  intent), notes where each message for the bot is in `SleepHeard` (ids only) and starts the machine through
  `claimRequestStart`, the request wake's claim. Every word from the waking daemon (announce, alarm, `POST
  /sandbox/sleep-watch/heard`) deletes the tokens; the last also hands the notes over once. A token Discord refuses, a
  start refused for standing or hours, a removed sandbox, and a start no daemon answered within a boot's time end it
  too. `main.ts` stops the watcher, closing every connection, before it disconnects Prisma.
- The free lane's idle collection (`src/sandbox/hosted/hosted-idle.ts`) measures from `Sandbox.personSeenAt`, the last
  moment a person was there: a browser's wake, or the `personAt` the daemon sends with its alarm as it sleeps. A
  notice stands only if it was sent after that moment, so a person coming back withdraws it without a write, and an
  alarm's start, which is nobody opening the sandbox, neither withdraws it nor has it mailed again. (2026-10-18:
  `lastSeenAt` is the boot announce, which a nightly cron's alarm stamps every night.) The teardown holds the app's
  advisory lock (`hosted-app-lock.ts`), which every start holds too, a wake's plain start included, and reads the
  person stamp, the notice and Fly's state again under it. A machine whose lock is held waits for the next day's
  pass. (2026-12-17) Without the lock, a wake landing between the sweep's look and the teardown lost the machine its
  owner had just opened (`specs/HostedStretch.tla`).
- Destruction needs a record (2026-10-05; [platform.md](../../docs/architecture/platform.md#when-the-platform-forgets)).
  The daily orphan reaper (`reapHostedOrphans`) destroys an app no row names only when its sandbox's tunnel id is in
  `SandboxTombstone`, when every machine in it is unclaimed warm stock this platform stamped, or when the app is completely
  hollow (0 machines and 0 volumes, holding neither compute nor disk; 2026-10-24). Any other unknown app is skipped as
  `forgotten` (beside `live`, `theirs`, `young`, `unknown`, `unreadable`), named in the hosted health log and in the admin
  digest, and never destroyed: an app with no machine used to be collected for its emptiness, which is what Fly losing a
  machine leaves of an app that still holds its volume disk. A pass destroys the oldest of what it may, up to a tenth of
  the fleet and at least three, and defers the rest; it refuses outright only when that is more than a quarter of the
  fleet. The DNS sweep follows the same rule for tunnel and challenge records (`deletedAmong`), at most 100 deletes a
  pass, and counts the rest as `deferred` or `forgotten`.
- A provision or a restart's replacement first reads the app named for the sandbox's token (`heldAppOf`). An app the
  provider still holds is adopted (`adoptHostedApp`): a machine this platform stamped is re-configured onto the volume
  it mounts and started, or a machine is made on the newest volume, in its region and at its size, with no cleanup
  record that could delete the app on a failure. An app holding a machine another deployment or nobody stamped is
  refused (`HostedAppNotOurs`, CONFLICT). The warm pool is asked only when Fly answers that no such app exists, since a
  claim rotates the token away from whatever disk is there.
- The health sweep (`hosted-health.ts`) drops a row whose app Fly answers 404 for (mailed once) or whose machine Fly
  answers 404 for inside a standing app (logged; a rotating slice of forty machines a pass), through
  `forgetHostedMachine`, ten a pass at most, under the app's lock and never for a row mid-build or mid-move. The
  retention sweep holds every person's app to its row once a day (`hosted-app-shape.ts`): a stray machine of ours older
  than half an hour is destroyed (ten a pass), and a foreign machine or a volume no row names is reported in the digest
  and left.
- A hosted sandbox can be made for one folder of the owner's computer. `hostedProvision` takes an optional `project`,
  a folder name held to the rule `ic` and the desktop app hold it to (sandbox-contract's `isProjectDirName`), and the
  machine boots with `SANDBOX_PROJECT_DIR=/work/<project>`, as `ic` starts a project container, so its daemon seeds no
  starter site beside the folder. It is built to order: warm stock's prewarm boot already put the starter site on its
  volume. No row records the folder; the machine's environment does, and every config that replaces a machine's (a
  restart, a rollback, a rebuild, a resize or a move, a restore from the trash, a wake's heal, the state gate's probe)
  carries it over from the config it replaces (`src/sandbox/hosted/hosted-project.ts`). A machine the provider lost is
  rebuilt as an ordinary sandbox. `hostedOffer` answers `projects: true` so an editor knows it may ask; an editor that
  never sends `project` gets an ordinary sandbox, as before. The folder itself arrives from the desktop app, which the
  editor's setup page hands a sync pairing once the machine is reachable: agents work on that copy, and the owner
  brings their changes back from the folder's window.
- How a new sandbox runs is its maker's answer to "Who handles the code here?" (`@intentic/constants` sandbox-mode.ts).
  `hostedProvision` and `setupCode` take an optional `mode`; `hands-off` puts
  `src/sandbox/profiles/hands-off.sandbox.toml` (which only sets `mode = "hands-off"`) in the machine's
  `SANDBOX_DEFINITION_SEED`, which the daemon applies once on an empty workspace, and the daemon then keeps the land,
  version and back-up rules standing for as long as the mode says so. `hands-on`, or no mode, seeds nothing. An older
  desktop app re-minting a setup code still sends `profile=desk`, read as hands-off (`arrivalMode`).
- A hosted sandbox can ask for its own update or rebuild (2026-12-19,
  `src/sandbox/hosted/self-change/hosted-self-change.ts`), so both take themselves once its agents are idle, as on the
  owner's own machine. `POST /sandbox/hosted/self-change` (connect token) takes `{ op: "update" }` or `{ op: "rebuild",
  hash, content }`, the same approved overlay the owner's Rebuild sends. `rebuild` is `requestHostedBuild` with
  `requestedBy: "sandbox"`, inside the owner's build limits. `update` restarts the machine onto the newest image
  (`hostedRestart`'s own path, after a two-second delay so the answer reaches the daemon first), or, when the sandbox
  runs an approved environment, rebuilds that on the new base (`rebuildOnNewBase`, `build/base-rebuild.ts`); it answers 409 when the sandbox
  already runs the newest image, 402 when its hours are spent and 403 while suspended. `GET /sandbox/hosted/self-build`
  reads back the build it started. Whether the sandbox may ask at all (the agents idle, the owner's switch, a breaking
  release, the guardrails' `sandbox.restart`) is the daemon's to decide; the platform only holds it to what the owner
  could press.
- A hosted image change goes through the state gate (`src/sandbox/hosted/gate/state-gate.ts`), the hosted half of
  the promise that every release reads the stored state of every earlier one. A restart, a rebuild, a rollback,
  or a wake that heals a stale tunnel first runs the target image's planner (`state-plan.js`) over the machine's own
  volume. It runs in a probe: the same machine with its daemon replaced by a sleep and none of the platform's
  credentials in its environment, asked through Fly's exec once it reads `started`. Fly has no read-only volume mount
  and no machine without a network, so unlike `ic`'s probe (`:ro`, `--network none`) this one mounts the volume
  read-write and can reach the internet; the planner it runs has no write mode, and it is the only command the probe
  runs. A target named by a tag is pinned to a digest first (the registry's, else the one Fly resolved for the probe),
  so the probe and the switch run the same image. A plan that says a conversion would fail, or a planner that crashed
  or answered what is not a plan, keeps the machine on its version and answers the owner in plain words (a restart's
  `CONFLICT`, a build's error). No plan to be had (an image older than the planner, a plan format newer than this
  platform reads, a probe that never comes up) lets the change go ahead as before the gate. The whole gate, probe to
  the new daemon's verdict, holds the app's advisory lock (`hosted-app-lock.ts`): a restart or rebuild waits for another
  change to the machine, a wake that meets one answers `CONFLICT` and is retried by the browser, and the hour meter's
  stop leaves a machine mid-change to its next tick. A resize, a move and a restore from the trash keep the running
  digest, so they have nothing to convert.
- A new version is kept once its daemon says it came up, not once Fly says it started (`gate/daemon-health.ts`). The
  gate asks the daemon's own `/health` through Fly's exec (`/usr/bin/curl -sf` on port 8787, the probe `ic` runs) until
  `boot.ready` with `state.journal` not open, and waits for the sandbox to check in (its announce moving `lastSeenAt`):
  three minutes to answer, ten once the journal was seen open. A version that does not start, exits after starting
  (Fly's restarts included), reads stopped, reports its journal `failed`, never commits it, never answers or never
  checks in is put back on the config and digest it had and started there, and the owner reads why (`HostedImageKept`,
  a restart's `BAD_GATEWAY`). The version put back is started without the wait: it is the one that ran. A rollback that
  fails is logged at error with both images and stamped on the machine's row (`strandedAt`), and the health sweep
  reports and mails it until the sandbox checks in again.
- An image the gate could not judge is on trial (`unprovenImage`): a rebuild applied to a stopped machine, or a version
  whose machine was stopped from outside while its daemon was waited for (a clean exit or a stop someone asked Fly for;
  a crash is not that). Its next start, a wake (`startOnTrial`) or a restart that keeps the digest, runs the same wait,
  and goes back to the image kept before it when the daemon does not come up.
- The machine's row keeps the way back (`gate/gate-row.ts`): an image change that takes records the pinned image it
  replaced and the overlay recipe that image carried (`previousImage`, `previousEnvironmentHash`), and the sandbox list
  says so (`canRollBack`). `hostedRollback` is owner-only and needs nothing of the daemon: it stops the machine, settles
  its stretch and switches to the kept image through the same gate and wait, keeping the image it left as the way
  forward, so a second press goes forward again. It records the platform digest it left (`skippedDigest`: the stock
  image's, or the left overlay's base), and a restart or a wake's heal does not move the machine onto it, nor rebuild an
  overlay on it, while `:stable` still resolves to it. No volume snapshot is taken or restored: the older build's own
  boot restores what the newer one had journaled.
- An overlay's base is a digest, never the tag's string (`build/hosted-build.ts`), since `HOSTED_IMAGE` is the moving
  `:stable`. A build pins its `FROM` to `<tag>@<digest>` as the tag resolves when it starts and keeps that digest
  (`baseDigest`, on the build, the machine and a trashed machine's row). "Already built", "reusable" and "the base
  moved" compare it with what the tag resolves to now, so "Restart & update" on an overlay machine rebuilds the approved
  recipe once `:stable` has moved. An overlay whose base digest was never kept reads as moved and is rebuilt once.
- The routes that change a machine and wait for it (restart, rollback, rebuild, wake, provision, tier change) lift
  Bun's per-request idle timeout (10s by default), which would otherwise close the request with no answer while the
  change went on.
- A daemon's announce may name its `version` (semver, at most 64 characters). It is stored on the sandbox row
  (`daemonVersion`), and an announce that names none, or something else, clears it.
- (2026-12-21) Which releases the sandboxes out there run (`src/admin/admin-versions.ts`), read off `daemonVersion`
  over sandboxes heard from in the last 30 days and not removed, the team's own accounts left out. `admin.versions`
  answers one row per version by lane (hosted, own machine) with how many were heard from this week, the machine
  agents by version from the week's host reports, and who a candidate floor would strand (`floor`, else the planned
  `NEXT_DAEMON_FLOOR`): counts by lane and up to 50 owners, most sandboxes first. A checkout's build (`0.0.0`) and a
  daemon of unknown age are never counted as stranded. The daily retention pass writes the closed day's counts to
  `sandbox_version_day` (version, lane, how many; nothing that names a sandbox), which `admin.versions` returns as
  90 days of `history`, and while a raise is planned it adds a digest line saying how many active sandboxes it would
  strand, or that it strands none.
- (2026-11-09) An accepted announce answers `presentationDigest`, and `POST /sandbox/presentation` a `digest` beside the
  name and logo: api-contract `presentationDigest` over the row's name and image. The daemon keeps a copy of both and
  asks again only when the digest moves, so the sandbox still shows them while this platform is down.
- The push relay's `send` marks the three refusals that end a channel (unknown device, rotated secret, a device its
  push service says is gone) with `data: { channel: "gone" }` (sandbox-contract `RELAY_CHANNEL_GONE`). The daemon
  forgets a relay channel only on that, never on a bare status a proxy could answer; a platform with no credential
  for the push service refuses unmarked.
- (2026-10-05) A daemon announces again every hour once registered (`_sandbox/sandbox` `announce.ts`), and every
  accepted announce moves `lastSeenAt`, so it is the sandbox's heartbeat rather than its registration. A 410 is still
  final. An announce may also name which copy it is (`AnnounceBodySchema`: `instance`, minted once per container
  start, `host`, `os`); one that does not leaves the record alone. The row keeps the last two distinct copies
  (`seenInstances`), and when their running stretches overlap by ten minutes or more, `duplicateSince` says since when;
  the owner's `sandbox.list` row carries `duplicateCopies: { hosts, since }` until one copy has been silent an hour
  (`src/sandbox/announce/announce-copies.ts`). A label that is too long is dropped, never a reason to refuse the announce.
- (2026-11-11) One active host per sandbox (`src/sandbox/active/active-host.ts`, the rules; `active/active-host-announce.ts`, the
  write). The row names the copy that runs it (`activeHost`: `host`, `os`, `env` the engine, `manager` ic, compose or
  other, `machineId`, `since`) and counts the takeovers that moved it (`activeEpoch`). The first announce of a copy
  that names its host sets it; after that only an announce carrying a `takeover` (the marker `ic` writes on a move or
  `ic sandbox claim`) newer than `since` moves it, written over the row as it was read, so two racing announces cannot
  both win. Every other announce changes nothing. The answer says `active`, `activeHost` and `activeEpoch` whenever
  the copy names a host; a copy that is not the active one goes on standby (the daemon's `standby.ts`).
  `duplicateCopies.active` names which of two copies is the active one. Rejected: "the last copy to announce wins",
  which is the fight it ends, and "the newest container wins", which a stale copy restarted by its keeper would win.
- (2026-10-05) `POST /setup/claim` takes optional `host`, `os` and `instance` form fields beside `code`
  (`SetupClaimerSchema`). The first claim that names a machine is kept (`setupClaimedBy`, cleared by every mint and by
  a release), and a claim of the same live code naming a different machine (another name, case aside, or another
  side) is answered 409 with a sentence that says where it was used and what to do; the same machine retrying is let
  through, and so is any machine once the first copy has reported its removal (`/sandbox/farewell`). A claim that names
  nothing is never refused for it. `ic` does not send these fields yet, so until it does nothing is refused.
- (2026-10-12) A setup run that fails after its owner has left gets one email to the owner
  (`src/sandbox/setup-failure-email.ts`). Every two minutes, under its own advisory lock, a sweep reads the sandboxes
  that never connected (no `lastSeenAt`, no `daemonUrl`, not hosted) whose newest setup report has a non-empty
  `failed` and is between ten minutes and a day old. It mails the owner when no claim came after the failure, the
  owner has not signed in since, and no other sandbox of theirs was created or first announced since. The mail names
  the stage, the first failure's problem (clipped to 600 characters), its remedy or a generic retry, a link back to
  `/setup?sandbox=<id>`, and, where the hosted lane is on and the owner is not suspended from it, the same page with
  `&machine=hosted`. The row keeps `setupFailureEmailedAt` and `setupFailureEmailedFor`: the run (its claim, or its
  code's expiry) and the failed checks. The same failure is never mailed twice, even when two runs on one claim
  report it. The next claim's failure is mailed again. The send happens before the stamp, so a refused send is
  retried on the next pass. The platform has no mail preferences to respect.
- (2026-10-05) `POST /sandbox/boot-report` keeps `retrying` and `drift` as the daemon sends them; both used to be
  dropped, so the editor never learned that a reachability probe had given up.
- A sandbox on its owner's own machine can be reported on from outside it, for when the browser cannot reach it
  (`src/sandbox/host-report.ts`). `ic sandbox fix` checks the machine (Docker, WSL, disk, container, daemon, tunnel)
  and posts what it found to `POST /host-report` as `{ sandbox, report }` (`HostReportPostSchema`: the 12-hex tunnel
  id and the report), with `Authorization: Bearer <report key>`. The platform stamps `at` and keeps the newest report
  of each reporter on the row (`hostReport`, as `{ reporters: { <machine|os|env>: report } }`, three reporters at most;
  a row written before holds one bare report and reads as one reporter). `sandbox.list` puts the newest on the owner's
  summary of an own-machine sandbox as `hostReport`, all of them newest first as `hostReporters`, and neither on a
  member's or hosted row. It answers 204 for a report stored, 400 for a malformed body, 401 alike for a wrong key and
  an unknown sandbox, and 404 for a hosted one. A report with the same `stage` and `outcome` as the same reporter's
  stored one, less than two seconds after it, is skipped and still answered 204, so `ic` never retries. A report may
  carry `env` (the WSL distro) and `upkeep` (the machine's upkeep counts), both optional. (2026-10-05) There was one
  slot, so a PC's Windows and WSL agents overwrote each other, and the throttle read one's report as the other's
  repeat.
- (2026-10-10) A sandbox on its owner's own machine can sleep: the machine's keeper stops one nobody has needed for a
  while (`ic sandbox sleep --idle`) and says so in a report carrying `asleep: true`. Waking it goes through the
  platform without the platform calling the machine. `sandbox.wake` on a sandbox intentic does not host stamps
  `wakeRequestedAt` and answers `{ ok: true }`. While any of its sandboxes sleeps, the machine asks
  `POST /host-report/wakes` with `{ asks: [{ sandbox, key }] }` (one tunnel id and report key per sleeper, 64 at most;
  the route takes no other credential). It is answered `{ wake: [tunnel ids] }`: the asks whose key matched and whose
  request is under ten minutes old. Each request is cleared as it is handed out, pinned to the stamp read, so it is
  delivered once. A sleep reported right after a healthy report with the same stage and outcome is not throttled.
  (2026-10-19) An ask may name `waitMs` (at most 30 000): with nothing asked for yet, the platform holds it, up to 25
  seconds, and answers as soon as a request for one of its sandboxes is stamped, with `held: true` so the machine asks
  again at once rather than pausing 15 seconds between asks, which was most of a local wake's wait. The keys are
  checked once; an ask none of whose keys match is answered at once and never held. `sandbox.wake` says each request
  through `src/sandbox/local-wake/wake-signals.ts`, to its own replica directly and to the others by Postgres `NOTIFY` on
  `sandbox_wake`, which every replica `LISTEN`s for on a connection of its own (listened again with a backoff when it
  drops). A held ask also reads again every ten seconds, so a lost notification costs at most that. A machine that
  hangs up is let go and handed nothing, a replica shutting down answers its held asks at once, and the hold lifts
  Bun's idle timeout for itself.
- (2026-10-29) Every ask also stamps `sleepCheckedAt` on the sleepers whose key matched, at most once a minute each,
  from the read the ask already makes; an ask that is not held reads the sandboxes due a stamp beside those with a
  request, so a token is decrypted once a minute per sleeper. Every summary row, a member's too, carries `sleep`
  (`host-report.ts` `sleepOf`): asleep when the newest report says so or a stamp is newer than it, awake again once a
  report or an announce comes after, and `wakeable` while its machine was heard within three minutes. A sandbox whose
  sleep report never landed still reads asleep from its machine's asks. Before this, every view of the account's other
  sandboxes said "not answering" about one that had only gone to sleep.
- The report key is lowercase hex HMAC-SHA256 over `intentic/host-report/v1` (`HOST_REPORT_KEY_LABEL`), keyed with
  the connect token. `ic` derives it from the container's env and keeps it, so the machine agent's own runs report
  with no code. The platform derives it from the token it keeps encrypted and compares in constant time, and it
  grants that one write and nothing else. The recovery panel's command carries a fix code instead
  (`sandbox.fixCode`: owner-only, NOT_FOUND for a hosted or removed sandbox, thirty minutes, the setup code's
  generator, each mint replacing the last), which `ic` redeems at `POST /host-report/claim` (`{ code }`) for
  `{ sandbox, key }`. The code stays redeemable until it expires; unknown, expired, removed and hosted all answer 404.
  Neither route is rate-limited, and a fix code carries the setup code's 65 bits. Releasing
  a hosted machine rotates the connect token, so it clears both columns with the setup ones.
- Organisation policy (`src/org/`) delivers central access profiles and a turn ceiling with its rules. Stored profiles are parsed individually and capped at 50; an invalid ceiling is dropped. It pins public-office preset groups and can restrict bound sandboxes to organisation
  members. Admin mutations lock the organisation row before checking the caller's current role and the last-admin
  rule. Binding also locks the sandbox row, shared with deletion and account erasure, so concurrent requests cannot
  delete a bound sandbox. An organisation admin must release it first. The personal owner remains; ownership transfer
  is still unfinished. [Organisation architecture](../../docs/architecture/organisations.md) describes enforcement and limits.
  An admin may leave once another admin exists; their removal answers `null` so the editor closes that console,
  rather than reading their removed membership and reporting a failure after the write succeeded.
- Deleting an account runs one erase path whichever side asks (`src/account-erase.ts`): Better Auth's `beforeDelete`
  for the owner's own deletion, `deleteUserAccount` for an operator's. Before the cascade, in one transaction, it queues
  every Fly app the account owns (live machines, trashed sandboxes, a release's held volume, a provision in flight)
  into `HostedCleanup` due now, queues the Stripe customer and subscription into `stripe_erasure`, moves the hosted
  standing onto `hosted_standing`, and deletes the sandboxes so a provision mid-flight cleans up after itself. Then it
  destroys the apps and deletes the Stripe customer at once, best-effort. The cleanup sweep retries a failed app every
  minute and is not held back by the orphan reaper's caps; the retention sweep retries a failed Stripe customer daily.
  Running it again after a partial failure is safe: the queues are upserts, and the standing is moved, not copied.
  If the account owns an organisation-bound sandbox, it refuses before any erasure work, after taking the sandbox
  locks. A database trigger also refuses a later account cascade while a bound sandbox remains.
  Rows keyed by the address go with it in the same transaction: its grants and pending invites to other people's
  sandboxes (`SandboxMember`) and its organisation seats (`OrgMember`). Each organisation the address sits in is locked
  before any sandbox, the order a bind takes them in. An organisation left with nobody is deleted. One that keeps its
  sandboxes to its people (`membersOnly`) moves to a new policy edition, so bound daemons drop the person on their next
  fetch. The erase refuses while the account is the only admin of an organisation other people are still in, the same
  rule an admin's own removal meets. (2026-11-24) Before this, a later account on the same address inherited them all.
  What the daemons' own rosters hold is theirs to change. (2026-12-21) The erase also refuses, before anything else is
  touched, while a wallet on a real-money network (Base, Solana) holds USDC or its balance cannot be read off the
  chain, and says to withdraw first (`src/wallet/wallet-erase.ts`). The wallet row is the only way anyone could sign
  for that money again. Test money (Base Sepolia, Solana Devnet) never holds an erase up. A withdrawal needs the
  platform's relayer on that chain (`CDP_RELAYER_NAME`, `CDP_SOLANA_RELAYER_NAME`); with it switched off, USDC there
  holds an erase up until it is spent. The custody account itself is not closed, since Coinbase CDP has no call
  that deletes one: the wallet, its payments, approvals and approvers cascade, and CDP keeps the key of an empty
  account. USDC sent to that address after the account is gone cannot be moved by anyone. Before the rows go, the
  account's open cards are cancelled at their rail, the Link sign-in is revoked, and the Issuing cardholder is set
  inactive, since Stripe deletes no cardholder (`releaseWalletCards`, best-effort: a rail that does not answer holds
  nothing up).
- A deleted account's hosted standing outlives it (`sandbox/hosted/abuse/carried-standing.ts`): the suspension, the
  abuse watch's strike count and the month's free minutes, keyed by HMAC-SHA256 of the Google subject and, beside it,
  of the canonical email (lowercased, a `+tag` dropped, and for Gmail the dots dropped), both under a key derived from
  `BETTER_AUTH_SECRET` with HKDF and a fixed label. The suspension gate, the hour meter and the abuse watch add it to
  whichever account's Google subject or canonical email hashes to it, so deleting an account and signing in again,
  with Google or by email, does not reset them; an operator's lift clears a carried suspension too. The retention sweep clears the standing twelve months
  after its latest change, the minutes when their month ends, and the row once both are gone. Rotating
  `BETTER_AUTH_SECRET` orphans every record. (2026-09-29: derived rather than a new env var, so no deployment has to
  carry one more secret. A dedicated key would survive a session-secret rotation, at the cost of one more thing to set.)
- Shared links (`src/share`, [platform.md](../../docs/architecture/platform.md#shared-links)) are off until
  `SHARE_ORIGIN` names their origin: unset, the sandbox's share routes answer 503 and the share host serves nothing.
  `SHARE_STORAGE` is `fs` (`SHARE_DIR`, default `.local/shares`) or `s3` (`SHARE_S3_BUCKET`, `SHARE_S3_ENDPOINT`,
  `SHARE_S3_REGION`, `SHARE_S3_ACCESS_KEY_ID`, `SHARE_S3_SECRET_ACCESS_KEY`; with an origin set and any of them missing
  the boot refuses). `SHARE_PASS_SECRET` keys the passes (empty derives one from `BETTER_AUTH_SECRET`, so rotating that
  ends every pass), `SHARE_GOOGLE_CLIENT_ID` offers invited visitors Google sign-in, and `SHARE_FILE_MAX_BYTES`,
  `SHARE_MAX_BYTES` and `SHARE_ACCOUNT_MAX_BYTES` lower or raise the contract's limits. The share routes are mounted
  as apps of their own (`share-mount.ts`), never `app.route`d in: their paths in the api's router turn Hono's
  SmartRouter to its TrieRouter, under which `/api/auth/**` matches nothing. The viewer's build comes from
  `@intentic/share-viewer`, resolved at the first request for it.
- `src/config.ts` is the one config schema; each field is an env var in SCREAMING_SNAKE. A lane whose credential is
  unset (Stripe, APNs, FCM, Repair's model keys, Fly) is switched off rather than failing the boot. `SECRETS_KEY` is the
  exception: with `NODE_ENV=production` (the image's) and no key, the boot refuses, since every OAuth token, connect
  token and setup payload would be written in plaintext (`src/crypto.ts`). Development still boots without it, with a
  warning. (2026-11-24) It used to warn in production too.
- The GDPR export (`me.export`, `src/me/data-export.ts`) answers every row about the caller, by account or by address:
  sandboxes with their reports, memberships, invites and organisation seats, the hosted lane with builds, migrations and
  out-of-memory kills, trash, trial and Repair usage, API token metadata, wallets and payments, cards and the card
  account (never a card's number, the Link tokens or the device code), push devices and project claims. Credentials (tokens, digests, codes, payloads, secrets) stay out, and every query names its columns.
- Bun runs the TypeScript source; there is no build. The image applies migrations and then refuses to start if the
  database differs from `schema.prisma` ([Dockerfile](Dockerfile)).
- Before it applies a migration, the boot dumps the database (`src/migration-backup.ts`): when `prisma migrate status`
  reports anything pending, `pg_dump` writes a custom-format dump to `MIGRATION_BACKUP_DIR` (default `/backups`, the
  self-host compose file's `migration-backups` volume), named for the time and the pending migrations. A failed dump
  stops the boot before anything is migrated, unless `MIGRATE_WITHOUT_BACKUP=1`. `MIGRATION_BACKUP_KEEP` (default 10)
  dumps are kept, and of several dumps for the same pending migrations, as a failing migration's restarts leave, only
  the first and the last. The image's `pg_dump` is PostgreSQL 18's, the server's major; a server on a newer major needs
  `POSTGRES_MAJOR` in the Dockerfile moved with it. The production stack (`intentic-platform`) keeps its own copy of
  the compose file, `intentic-platform.compose.yaml` in radarsu/infra (Komodo's copy while the stack is still moving off
  Komodo), so the volume has to be added there as well; without it, the first deploy that carries a migration stops at
  the backup. (2026-10-15: there are no down migrations, several migrations drop or
  rename, and the old image's boot refuses a migrated database, so a dump taken just before is the only way back.)
- [specs](specs) holds a TLA+ model of the hosted awake-hour meter.

## Layout

| Directory | What it holds |
| --- | --- |
| `src/sandbox` | Sandbox routes, reachability grants, loopback DNS, trash; `hosted/` runs the Fly lane |
| `src/sandbox/hosted` | Fly client, provisioning, pool, meter, builds, migrations between machines, the Stripe plan |
| `src/admin` | Operator panel routes behind `ADMIN_EMAILS` and `ADMIN_SIGN_IN`, each call audited |
| `src/desktop` | Desktop sign-in handoff over the `intentic://` deep link |
| `src/fleet` | `/fleet`: an API token lets a sandbox create sandboxes for its owner, and give itself up when its card goes |
| `src/invite` | Emailed invitations to share a sandbox |
| `src/me` | The caller's profile, their look and reading preferences kept with the account (`/me/preferences`), and the GDPR data export |
| `src/tokens` | Account-level API tokens |
| `src/projects` | Account-level report routing ([account-routing.md](../../docs/architecture/account-routing.md)): which of an owner's sandboxes claims which project (`/rpc` `projects.*`, owner only), and the directory a sandbox asks (`/projects/resolve`, connect token) for the claiming sandbox's address and a signed pass, which says when the two sandboxes are not in the same organisation. `/projects/route` (`route-resolve.ts`) answers the same for routing as a person: a pass for one scope (report, drop, read, task) to a sandbox the named person reaches, whoever owns it. A notary, never a mailbox: report content goes daemon to daemon |
| `src/directory` | The directory of listed sandboxes: a sandbox announces its signed card with its identity document (`/directory/announce`), withdraws it (`/directory/withdraw`) or searches the others' (`/directory/search`), all over the connect token, 30 announces and 120 searches an hour per sandbox. The card is kept only once it verifies against a document that is the caller's own (its tunnel id, its address as checked in), never altered or signed here, and nothing is fetched from a sandbox; an operator may hide one (`admin.directoryHide`), and a lapsed card goes 30 days on. A sandbox whose home is another platform is listed here once its owner attaches it by address and pins the row to its identity on its signed consent for this platform's `API_URL` and the owner's email (`sandbox.pinIdentity`, `listed-identity.ts`). It then announces at `/directory/listed/announce` and withdraws at `/directory/listed/withdraw` with no token: the card and document are held to the pinned key (a document whose `prev` the pinned key signed moves the pin), to the row's address, and a withdrawal to the sandbox's signed `withdraw` for this platform. Both answer 404 for an identity no row is pinned to, and one key is pinned on one row at most: two pins of one key at once wait on that key's lock, and the later one moves the pin (2026-12-17; the second used to fail on the unique key and answer 500) |
| `src/pool-signals` | Run-outs shared across one owner's sandboxes ([account-routing.md](../../docs/architecture/account-routing.md)): the latest run-out of each AI subscription pool, the account named only by an HMAC of the provider's own ids under the owner's key (`/pool-signals/key`, `/pool-signals/report`, `/pool-signals/read`, connect token). Every row is the reporting sandbox's owner's; a sandbox reads only its owner's rows for the fingerprints it names, never its own reports; rows go after eight days |
| `src/compat` | Compatibility reports for the windows-apps catalog: `POST /compat/reports` takes `{ payload, signed }`, the payload signed as the sandbox under `ext:intentic.windows-apps/compat-report` — no session, no connect token; the identity document and signature in the body are the whole credential (60 reports an hour per fingerprint). Rows keep a SHA-256 of the document's key fingerprint and the record fields, never the document. `GET /compat/summary` is public, cached five minutes (`Cache-Control: public, max-age=300`), and counts distinct fingerprints over the last 180 days; rows go after 365 (retention) |
| `src/push-relay` | Push relay for native installs: APNs for the iPhone app, FCM for the Android editor and Intentic Device apps, never carrying a notification's words to Android |
| `src/repair` | The desktop app's Repair agent ([below](#repair-post-apirepairturn)): turns on the platform's own model keys, a daily allowance per account |
| `src/wallet` | Agent wallet ([below](#agent-wallet)): x402 and MPP payments on Base and Solana signed by a custody provider under the owner's whole policy, checked here on every signature; the owner's approvals, pinned passkeys, history, withdrawals and funding over `/rpc` `wallet.*`; each signature's fate read off the chain when the wallet is read; single-purchase cards on Stripe Issuing or the owner's Link wallet ([below](#cards)) |
| `src/google-connect` | Connect Google: the Google Workspace card's sign-in on the platform's own OAuth client (`GOOGLE_WORKSPACE_CLIENT_ID`, `GOOGLE_WORKSPACE_CLIENT_SECRET`; redirect URI `WEB_ORIGIN/oauth/google.html`). Builds the consent URL, trades the popup's code (PKCE, session required), and trades a sandbox's refresh token for an hour of access (`POST /google-connect/access-token`, connect token). Stores nothing; both unset, it 404s |
| `src/share` | Shared links ([platform.md](../../docs/architecture/platform.md#shared-links)): the sandbox's routes (`/sandbox/shares…`, connect token), the share origin's page, frame, assets and viewer API (`SHARE_ORIGIN`, a host of its own, routed by Host ahead of everything else in `app.ts`), passes, rate limits, view counts, the opened and report mails, expiry and purges, and the store (a directory or an S3/R2 bucket). The platform holds only ciphertext and never a link's key |
| `src/e2e` | Suites against real Fly and Stripe, gated by `INTENTIC_E2E`; hermetic ones on Docker's Postgres (the hosted plan, wake signals, shared links), gated by `INTENTIC_E2E_HERMETIC` |

## Agent wallet

A member's USDC wallet on Base, Base Sepolia, Solana or Solana Devnet, one per account and network, whose key a
custody provider holds (`src/wallet/`). The sandbox asks over its connect token (`/wallet/ensure`, `/wallet/sign`,
`/wallet/sign-svm`, `/wallet/settle`, `/wallet/payments`, `/wallet/status`); the owner acts over their session (`wallet.setPolicy`, `status`, `history`,
`pinApprover`, `unpinApprover`, `approve`, `withdraw`, `fund`). The container is not a trust boundary, so the signer
reads every rule from this database and never from the request (2026-12-21; before, it enforced only the two caps and
the rest lived in the daemon):

- `wallet-rules.ts`, on every signature: USDC on a known network only, `from` the account's own wallet, the stated
  amount equal to the authorization's value, a window of at most 600 s, the per-payment ceiling, and a host on
  `denyHosts` refused. Entries cover their subdomains (`hostCovers`, the daemon's own reading). A payment over
  `unaskedMaxUsd`, or to a host off a non-empty `allowHosts`, needs an `approvalId`; without a valid one the answer is
  428 `approval_required: …`.
- `wallet-svm.ts`, on every Solana signature (`/wallet/sign-svm`, 2026-12-21): the sandbox builds the x402 SVM
  `exact` transaction and the platform reads it back from its bytes (sandbox-contract
  `protocol/solana/x402-svm.ts`) before any rule runs. It signs only a v0 or legacy message with two signers, no address lookup tables and exactly four
  instructions: a compute-unit limit (at most 400,000) and price (at most 5 lamports a unit), one SPL `TransferChecked`
  of the network's USDC mint at 6 decimals, from this wallet's associated token account under this wallet's authority,
  to the associated token account of the approved `payTo`, of exactly the stated amount, and a memo of 1 to 256 bytes.
  The fee payer is another account, and no account sits unused. Anything else is refused with the reason, 403. Then
  the same rules as a Base signature apply, with the approval's digest over the base58 `payTo` as written. The row is
  keyed by the SHA-256 of the message (the transaction's id is the fee payer's signature, made after it leaves) and
  keeps the last block height it can land at, which the platform reads itself (the processed height plus twice a
  blockhash's 150 blocks), never the sandbox's word. The custody provider's answer is checked to be the same message
  signed by this wallet before it is handed back.
- `wallet-approvals.ts`: an approval is keyed by the digest of its subject (sandbox-contract
  `protocol/wallet/wallet-approval.ts`), made over the session for one of the account's own sandboxes (`"platform"` for a
  withdrawal), good for ten minutes and one signature. A passkey co-signature is verified under a key the owner pinned
  beforehand (a pin proves holding the key over the `pin` subject; at most ten per account; `rpId` must be
  `WEB_ORIGIN`'s host), and `requirePasskey` refuses an approval without one. One co-signature makes one approval: the
  same card and subject asked again answers the standing approval, and a spent one is refused.
- `wallet-mint.ts`: the day's cap is read, the approval spent and the payment row written (`signed`, the nonce, the
  window, how it was approved, which sandbox and conversation asked) in one serializable transaction before the
  custody provider signs. A refused signature drops the row and gives the approval back. The very same authorization
  asked again signs under its first row. The cap counts `signed` and `settled` x402 rows of the UTC day; an `expired`
  one frees what it held, and a withdrawal never counts.
- MPP (2026-12-21): the daemon also pays MPP challenges (the `usdc` and `solana` charge methods) through these same two
  routes and rules, and nothing here tells them apart: a payment row of the same kind, under the same approval
  subject. On Base the authorization's nonce is bound to the challenge (keccak256 of its id, realm and request, as
  draft-usdc-charge-00 has it) instead of random, and its window ends at the challenge's expiry at the latest. One
  challenge is therefore signed into one authorization at most: the very same one asked again signs under its first
  row, and any other under its nonce is refused (409). On Solana the transaction is the x402 one.
- `wallet-ledger.ts`, `wallet-reconcile.ts`: only the chain moves a row out of `signed`, and no timer asks it. A read
  that depends on a row asks USDC's `authorizationState` for up to 20 of that wallet's rows first: a signature and the
  status ask about rows whose window closed five minutes ago (they may still hold the day's cap), the history and
  `/wallet/payments` about every open row. A used nonce settles the row, and a closed window with the nonce unused
  expires it. An RPC failure leaves the row `signed`, still counted, for the next read. The daemon's `/wallet/settle`
  adds the transaction hash and reads that one row at once. Approvals are kept until their account goes: a
  co-signature's challenge carries no time, so the spent row is what refuses it replayed. A Solana row is read off the
  chain by its message instead (sandbox-contract `protocol/solana/x402-svm-chain.ts`): a signature the daemon
  reported is fetched and its message compared; otherwise, once the finalized height passes the row's last height, the wallet's
  recent signatures are searched for the message. Found and succeeded settles it, with that signature as its
  transaction; not found, or landed and failed, expires it.
- `wallet-withdraw.ts`: money leaves only under an approval of the exact `withdraw` subject (network, address,
  amount). On Base the member's account signs an EIP-3009 transfer to the owner's address, and the platform's relayer
  account sends it, paying the gas. On Solana (2026-12-21) the address must be a wallet's key: not this wallet, not its
  USDC account, nor any other address a program derived. The platform builds one transaction on a blockhash of its own
  RPC (sandbox-contract `protocol/solana/svm-withdraw.ts`): a compute budget, the associated-token program's
  CreateIdempotent for the address's USDC account, and one `TransferChecked` from the wallet's. It tries it unsigned
  (`simulateTransaction`), so a relayer short of SOL or a transfer the chain would fail is refused before any approval
  is spent. Then the member's account signs as the transfer's authority and the Solana relayer as fee payer, both with
  CDP's `sign/transaction`, and the platform sends it with its RPC's `sendTransaction`. CDP's own Solana send is not
  used: it signs and sends in one and picks the blockhash itself, so the message it sends might not be the one
  recorded. The row is keyed by the message's hash, like a Solana payment. A send that fails leaves the row `signed`
  for the chain to settle or expire. The generic gateway has no relayer and refuses.
- `wallet-fund.ts`: Base Sepolia and Solana Devnet answer Circle's faucet. Base mainnet answers a Coinbase Onramp
  session for the address when `WALLET_ONRAMP=true` and the CDP API key is set, and otherwise refuses, naming the
  address to send USDC to, as Solana mainnet always does.

Configuration. `WALLET_CUSTODY_PROVIDER` picks the custody provider, and the wallet is off (every route 404) until that
provider's credentials are all set:

- `generic` (the default) is an HTTP gateway at `WALLET_CUSTODY_URL` under `WALLET_CUSTODY_KEY`. It cannot withdraw,
  and holds no Solana wallets.
- `cdp` is Coinbase CDP Server Wallet v2 (`wallet-cdp.ts`), under `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET` and
  `CDP_WALLET_SECRET`. The API key can be Ed25519 (base64) or EC (PEM). Each call carries CDP's Bearer JWT; account
  creation, signing and sending also carry the Wallet Secret's `X-Wallet-Auth` JWT with the body's hash
  (`wallet-cdp-auth.ts`). Retried writes carry an `X-Idempotency-Key` derived from the act. A member's account is
  found or made by the name `w-` plus 34 hex digits of SHA-256 over `<user id>:<network>`: an EVM account on Base, a
  Solana account (`/v2/solana/accounts`) on Solana, which signs with `sign/transaction` on CDP's cluster name
  (`solana`, `solana-devnet`). CDP does not validate what it signs there; `wallet-svm.ts` is what does.
- `CDP_RELAYER_NAME` (default `intentic-relayer`) is the platform's own CDP account that sends withdrawals. It is made
  on first use, and the operator funds its address with a little ETH on each network. Empty switches withdrawals off.
- `CDP_SOLANA_RELAYER_NAME` (default `intentic-solana-relayer`) is the same on Solana: a CDP Solana account, made on
  first use, that pays each Solana withdrawal's fee (two signatures and a priority fee, 16,000 lamports at most). Where
  the owner's address has no USDC account yet, it also pays that account's rent (2,039,280 lamports, about 0.002 SOL),
  which the owner then holds. The operator funds its address with SOL on each cluster. Empty switches Solana
  withdrawals off.
- `CDP_ACCOUNT_POLICY_ID`, optional, is a CDP account policy attached to every member account, so that CDP itself
  refuses to sign anything but a USDC transfer. Create it once (`POST /platform/v2/policy-engine/policies`):

  ```json
  { "scope": "account", "description": "Intentic member wallets, USDC transfers only", "rules": [
      { "action": "accept", "operation": "signEvmTypedData", "criteria": [{ "type": "evmTypedDataVerifyingContract",
        "operator": "in", "addresses": ["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "0x036CbD53842c5426634e7929541eC2318f3dCF7e"] }] },
      { "action": "reject", "operation": "signEvmHash" },
      { "action": "reject", "operation": "signEvmTransaction", "criteria": [{ "type": "ethValue", "ethValue": "0", "operator": ">=" }] },
      { "action": "reject", "operation": "sendEvmTransaction", "criteria": [{ "type": "ethValue", "ethValue": "0", "operator": ">=" }] },
      { "action": "reject", "operation": "signEvmMessage", "criteria": [{ "type": "evmMessage", "match": ".*" }] } ] }
  ```

  CDP rejects any operation a rule targets that no accept rule matches, so typed data for another contract is refused
  too. The relayer must not carry this policy.
- `CDP_SOLANA_ACCOUNT_POLICY_ID`, optional, is the same fence for the Solana accounts: a transaction calling only the
  programs a payment or a withdrawal calls (the associated-token program for a withdrawal's CreateIdempotent), moving
  only USDC, and no message signing or sending. The criteria are as CDP's OpenAPI spells them; this policy has not been
  run against CDP itself. The Solana relayer must not carry it.

  ```json
  { "scope": "account", "description": "Intentic member Solana wallets, USDC transfers only", "rules": [
      { "action": "accept", "operation": "signSolTransaction", "criteria": [
        { "type": "programId", "operator": "in", "programIds": ["ComputeBudget111111111111111111111111111111",
          "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
          "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"] },
        { "type": "mintAddress", "operator": "in", "addresses": ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"] } ] },
      { "action": "reject", "operation": "sendSolTransaction", "criteria": [{ "type": "solValue", "solValue": "0", "operator": ">=" }] },
      { "action": "reject", "operation": "signSolMessage", "criteria": [{ "type": "solMessage", "match": ".*" }] } ] }
  ```

### Cards

(2026-12-21) For a merchant that takes cards and not x402, the agent gets a card made for one purchase
(`src/wallet/cards/`: the sandbox's door in `wallet-cards.routes.ts`, the owner's in `wallet-cards.orpc.ts`). A
platform offers either rail, both or neither:

- **Stripe Issuing**: a single-use virtual card on the operator's own Issuing account, made out to a cardholder the
  owner sets up once. It spends the operator's Issuing balance. The operator recoups that from its users by its own
  arrangement; nothing here bills the owner.
- **Link**: a card from the owner's own Link wallet, through a Link spend request. Link asks the owner again in Link's
  own app before it releases the card, whatever was approved here. Link agent payments are for US and Canada Link
  customers only ("Agent payments are available to US and Canadian customers", Stripe's Link agent wallet docs).

The sandbox asks over its connect token (`/wallet/cards`, `/wallet/card/issue`, `/wallet/card/credentials`,
`/wallet/card/cancel`). The owner acts over their session (`wallet.cards`, `setCardholder`, `linkConnect`, `linkPoll`,
`linkDisconnect`, `cancelCard`) and approves each purchase with `wallet.approve` and the `card` subject.

- A card is made only under an approval of exactly its rail, merchant host, amount and currency, given for the sandbox
  that asks. The approval is spent in the same serializable transaction that writes the card's row
  (`card-lifecycle.ts`), and a rail that refuses gives it back. `requirePasskey` on any of the owner's wallets asks a
  passkey for cards too. The sandbox names each purchase (`purchaseId`): the same id again answers the same card, so a
  daemon that lost an answer reads it back with `/wallet/cards` instead of asking for a second card.
- The card's limit is the amount plus `WALLET_CARDS_BUFFER_PERCENT` (at most 20), for tax or shipping the merchant
  adds. The card lives `WALLET_CARDS_LIFE_MINUTES` from the request, then a sweep, once a minute, cancels it at its rail.
- The number and CVC are read from the rail when the sandbox asks, answered only to the sandbox that asked and only
  while the card is live, and never written down. The Link tokens and the device code in progress are stored encrypted
  with `SECRETS_KEY`.
- Issuing (`card-stripe.ts`, `card-webhook.ts`): the card carries a spending limit for its whole life and Stripe's
  `cancel_after.payment_count = 1`. Stripe asks `POST /wallet/cards/webhook` whether to approve each authorization, and
  the answer is yes only for the first purchase within the limit, in the card's currency, while the card is live; a
  card it does not know is declined. A verification hold of a dollar or less passes once. The card is marked used and
  cancelled at Stripe once its purchase is authorized or captured. Stripe's own words for what reading the number
  takes: "if you're generating virtual cards for use by your users, you might be considered a Service Provider under
  PCI-DSS rules". Reading full card numbers from Issuing through the API therefore needs the operator's own PCI-DSS
  compliance. Stripe's API does not check it, so `WALLET_CARDS_STRIPE_PAN_ATTESTED=true` is the operator saying so,
  and Issuing stays off without it.
- Link (`card-link.ts`, `card-link-account.ts`): the owner connects their Link wallet with Link's device sign-in. The
  editor shows Link's page and code and polls `linkPoll`, which asks Link at most once per interval Link names.
  Refresh tokens rotate, so a new pair is written compare-and-set on the old one. A spend request carries an
  `idempotency_key` in its body, the card row's id; Link refuses a repeat with 429 rather than answering the first,
  so a request whose answer was lost is never sent again. `buffer_amount` is experimental at Link: when Link refuses
  it, the request goes again without it and the limit is the amount. Link gives the owner 30 minutes to answer there;
  the card's own life, counted from the request, is shorter by default and ends it first. An approved card whose
  amount, currency or merchant differs from the request is cancelled and refused.
- Link's device sign-in endpoints (`/device/code`, `/device/token`, `/device/revoke` on `LINK_LOGIN_URL`) are
  inferred from the source of link-cli and openbot. Stripe's API reference does not document them; it documents an
  authorization-code flow with a confidential client instead. They may change without notice.

Configuration. Each rail is off until it is configured, and with neither on every card route answers 404:

- Issuing needs `WALLET_CARDS_STRIPE_KEY`, `WALLET_CARDS_STRIPE_WEBHOOK_SECRET` and
  `WALLET_CARDS_STRIPE_PAN_ATTESTED=true`. Point a Stripe webhook at `/wallet/cards/webhook` with
  `issuing_authorization.request`, `issuing_authorization.created`, `issuing_authorization.updated` and
  `issuing_transaction.created`. Stripe waits two seconds for the answer to a request. `WALLET_CARDS_CURRENCY`
  (default `usd`) is the Issuing balance's currency, and an Issuing purchase in any other is refused.
- Link needs `LINK_CLIENT_ID`, the client id Link issued the operator. `LINK_API_URL` and `LINK_LOGIN_URL` default to
  Link's own hosts.

## Model browsing

The public model browsing feed (`GET /api/model-catalog`, `src/models/`) is refreshed by a replica-locked background
job. It checks hourly and re-reads each integration source after six hours. Only a complete, nonempty upstream read
replaces its database snapshot; outages retain the previous verification time. Snapshots a week old are withheld.
The feed contains model IDs and labels only and establishes no subscriber's access.

Set `MODEL_CATALOG_SOURCES` to a JSON array of integration sources, using **platform-owned service credentials** in
`headers`, never customer credentials. Each entry has `provider` (the native integration ID), an HTTPS `url`, `format`
(`anthropic`, `openai`, or `catalog`) and `include` (a stable ID filter). `catalog` accepts `{ "models": [{ "id": "…",
"label": "…" }] }` from an integration-aware publisher. API formats read `data` and pagination; Anthropic retains
source order and OpenAI IDs are ordered by numeric release. Choose sources and filters for the integration's chat
models, rather than publishing a broad vendor list of embeddings or unrelated API products. A source is configured
once; model release numbers are discovered, not configured. An unconfigured integration offers connection without
model versions. The entire configuration field is secret-masked in startup logs.

For example, a platform-owned Anthropic catalog source can be configured as:

```json
[{"provider":"claude","format":"anthropic","url":"https://api.anthropic.com/v1/models","include":"^claude-","headers":{"x-api-key":"<platform-owned key>","anthropic-version":"2023-06-01"}}]
```

The source advertises model names; the connected Claude account remains the authority on what that subscriber can run.

## Key files

- [src/main.ts](src/main.ts) — boot: config, Prisma, the background jobs, `Bun.serve`.
- [src/app.ts](src/app.ts) — the Hono app: middleware, daemon-facing routes, sub-apps, the oRPC mount at `/rpc`.
- [src/ingress.ts](src/ingress.ts) — serves a machine-facing route under its entry in the contract's ingress table.
- [src/router.ts](src/router.ts) — the oRPC router, one entry per domain, shaped by `@intentic/api-contract`.
- [src/config.ts](src/config.ts) — every setting, its env var and its default.
- [src/migration-backup.ts](src/migration-backup.ts) — the dump the boot takes before migrating, and which dumps it keeps.
- [src/sandbox/hosted/hosted.ts](src/sandbox/hosted/hosted.ts) — provisioning and waking hosted machines.
- [src/sandbox/reachability.ts](src/sandbox/reachability.ts) — the hostname and signed grant each sandbox gets.

## Commands

```sh
pnpm db:up                             # repo root: Postgres in Docker, migrations applied once DATABASE_URL is checked to reach it
pnpm --filter @intentic/api dev        # watch mode, reads the root .env
pnpm --filter @intentic/api test
pnpm --filter @intentic/api fleet      # read-only: what the platform runs on Fly, and for whom
```

## Restoring from a pre-migration backup

A dump is the database as it was just before a migration, so anything written after that is lost by restoring it. Run
these in the stack's directory on the host: `_tools/selfhost/platform`, or in production
`/root/.intentic/machine/stacks/intentic-platform` on z440 after `export COMPOSE_FILE=intentic-platform.compose.yaml`
(its compose file is not named `docker-compose.yml`).

1. Find the dump. Its name says when it was taken and which migrations were about to apply:

   ```sh
   docker compose run --rm --no-deps api ls -l /backups
   ```

2. Stop the api, so nothing holds a connection to the database:

   ```sh
   docker compose stop api
   ```

3. Restore it. `--clean --create` drops the database and recreates it from the dump, which also removes tables the
   migration added; `pg_restore` connects to the `postgres` maintenance database to do that, hence the swapped name
   at the end of `DATABASE_URL` (the compose file's URL has no query string):

   ```sh
   docker compose run --rm --no-deps api sh -c \
       'pg_restore --dbname="${DATABASE_URL%/*}/postgres" --clean --if-exists --create --exit-on-error "$1"' \
       restore /backups/pre-migrate_20261015T093005Z_20261013120000_organisations.dump
   ```

4. Run the build from before the migration. Self-hosted: set `INTENTIC_IMAGE_TAG=sha-<short sha>` in the stack's
   `.env` and `docker compose up -d api`. In production, never edit the `.env` by hand (the next deploy refuses a
   `.env` it did not write): press Roll back on the Deployments board, or have the agent call `rollback_environment`,
   which redeploys the deploy before the migration with its images pinned to the digests it ran, and the registry
   trigger keeps those pins until the next deploy; or set `INTENTIC_IMAGE_TAG` in the stack's `env` in radarsu/infra's
   `.intentic/stacks.json` and deploy that commit. Its boot finds nothing pending and its schema check passes.
   Redeploying `latest` would apply the same migration again, after taking a new dump.

`pg_restore --list <dump>` reads a dump's contents without restoring it; the boot runs it on every dump it writes.

## Repair (`POST /api/repair/turn`)

Session-authenticated turn endpoint for the desktop Repair agent. Tool definitions and the system prompt live on the server; the app executes tool calls locally. Allowance is **48 turns per user per UTC day** by default (`REPAIR_DAILY_TURNS`), for an account with a Google sign-in linked.

The turn runs on the platform's own model keys (`src/repair/repair-upstream.ts`): `REPAIR_KEYS` and `REPAIR_MODELS`, and where either is empty `TRIAL_KEYS` and `TRIAL_MODELS`, the names Repair shared with the free trial. The trial was retired on 2026-12-21, and a deployment that set only those keeps Repair with no change. A refused key passes the turn to the next key, and a model that refuses on every key or does not answer within 20 seconds passes it to the next model; with no models named, those are Google's `gemini-flash-latest` and then `gemini-flash-lite-latest`. Repair answers 404 when neither name holds a key.
