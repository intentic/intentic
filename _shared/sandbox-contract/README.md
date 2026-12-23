# sandbox-contract

The wire contract between the editor and the sandbox daemon: every route, its schemas and its access policy, as one oRPC contract both ends compile against.

```mermaid
flowchart LR
    web["Editor<br/>typed oRPC client"] --> contract(["sandboxContract"])
    ext["Extensions<br/>api.sandbox.rpc"] --> contract
    contract --> daemon["Sandbox daemon<br/>route factories"]
    daemon -- "device · webext · phone<br/>runner contracts" --> peers["Machines · browser extension<br/>phones · runners"]
    contract -. "contract.lock.json" .-> shrink["contract-shrink<br/>CI check"]
    contract -. "generated from" .-> openapi["sandbox-openapi"]
```

- Each subject pairs a route group in `src/contracts/*.contract.ts` with its wire shapes in `src/schemas/`.
  `/health.atRestEncryption` reports whether auth-root store encryption is active and names its covered stores;
  older daemon responses leave it absent in `DaemonHealthReadingSchema`.
  `src/index.ts` assembles them into `sandboxContract`, which the daemon implements per domain and the browser calls
  through one typed client.
- The AI literacy routes return the effective notice and its text hash, accept each member’s own confirmation, and let maintainers list confirmations. The notice stays off until opted in. Visitor chat disclosure is on unless explicitly disabled.
- Policy sits beside each route: `procedure()` declares how a request authenticates, which member tier it needs and how
  far a control token reaches. A route that takes and answers JSON on the caller's session is a procedure. Outside oRPC,
  in `RAW_ROUTES`, stay streams, WebSocket upgrades, bodies of bytes, `/health`, and doors with a credential of their
  own (a machine's link, a webhook, another sandbox). One of those that answers plain JSON has its input and answer
  schemas in `RAW_JSON_ROUTES` under the same key, which the editor's `sandboxRaw` fetches by and parses with;
  any other caller builds the path with `rawRouteUrl` (or `procedurePath` for a procedure it calls without oRPC's
  client), so no route is spelled a second time. A route whose body is bytes (a file, a WAV, a tar) is marked `bytes`,
  and its caller passes a Blob, an ArrayBuffer or a string.
- Four contracts run the other way. `deviceContract`, `webextContract`, `phoneContract` and `runnerContract` are served
  by a user's machine, the browser extension, the phone app and a runner over the socket each one opens, with the
  daemon as the client. The phone's is carried as plain JSON-RPC (`src/protocol/doors/phone-protocol.ts`), since its far end is
  a Kotlin app; `golden/phone-wire.json` holds example frames that both ends test against.
- Another sandbox's task, follow-up or note is composed and recognised in one place (`src/events/arrivals/sandbox-words.ts`):
  the record keeps it as the prompt it was, and the editor and the phone read it as that sandbox's words, never the
  owner's bubble. `golden/sandbox-words.json` holds the phone's Rust reader to the same answers.
- The sandbox-to-sandbox protocol lives here whole, since two
  daemons and the editor must agree on every byte of it: its wire and editor shapes in `src/schemas/s2s.ts`, and its
  primitives in `src/protocol/s2s/`, imported as `@intentic/sandbox-contract/s2s`: canonical JSON, hybrid Ed25519 and
  ML-DSA-65 signatures, X25519 and ML-KEM-768 key agreement, the identity document and its rotation table, addresses
  and their TXT records, the envelope, and call sessions; and (2026-11-28) an extension's sign domains
  (`ext:<publisher.name>/<purpose>`, `signExtensionPayload` and `verifyExtensionPayload`) and the passkey co-signature
  on an approval (`PasskeyCosignSchema`, `cosignChallenge`, `verifyPasskeyCosign`, which verifies with WebCrypto and is
  imported alone by `schemas/approvals.ts`, so no curve code loads with the schema). They are plain JavaScript on the
  `@noble` libraries, so Node, Bun and a browser run the same code; Bun has no ML-KEM in `node:crypto`.
- The crypto suites (`docs/architecture/cryptography.md`) live in `src/protocol/crypto/`, imported as
  `@intentic/sandbox-contract/crypto`: `hkem/1` (X25519 and ML-KEM-1024 into one HKDF-SHA256 key, then AES-256-GCM),
  `hsig/1` (Ed25519 and ML-DSA-87) and `hsig-root/1` (Ed25519 and SLH-DSA-SHA2-256s), over raw bytes so the Rust port
  (`_shared/pq-suite`) and the phone's Kotlin agree on them. `golden/crypto-suites.json` holds every port to the same
  bytes; `scripts/write-crypto-golden.mjs` writes it again.
- (2026-12-01) The platform's signed tokens each have an hsig/1 version beside the Ed25519 one: `pa2`, `sp2`, `ot2` and
  `ig2` (`mint…Pq` and `verify…Pq` in identity-assertion.ts, sandbox-pass.ts, owner-ticket.ts and ingress-contract.ts),
  the same payload signed under a domain per kind (`policy/platform-tokens/hybrid-token.ts`, whose names a browser bundle can take
  alone from `hybrid-token-names.ts`). `ingress-contract.fixture.json` holds `ig2` cases beside the `ig1` ones
  (`publicKeyPq`, `grantsPq`), which `scripts/write-grant-vectors.mjs` writes again and the Rust edge reads too.
- The keyring's two primitives live in `src/policy/keyring-seal.ts`, shared by the daemon, the desktop keyring and the
  machine agent: the sealed box (X25519, or `hkem/1` once the receiver has shown a post-quantum key) and the grant, the
  sandbox's signed word for one use of one value. A grant is signed with Ed25519 (`sig`) and, from 2026-12-01, `hsig/1`
  as well (`sigPq`, by the post-quantum half of the same signing key, published at `GET /keyring/keys` as `signPq`) for
  a keyring that lists hsig/1 in `grantSigs`. The same file states the no-downgrade rule once for boxes, pins and grant
  signatures: once a verifier has pinned the sandbox's hsig/1 key, a grant without a `sigPq` that verifies under it is
  refused. `src/policy/admin/admin-grant.ts` signs an administrator run's grant with the same pair under its own
  domains, always with `sigPq`, which remoted's Windows service verifies. `golden/keyring-seal.json` (the phone's
  Kotlin) and `golden/admin-grant.json` (remoted's Rust) hold the other ends to these bytes, written again by
  `scripts/write-keyring-golden.mjs` and `scripts/write-admin-grant-golden.mjs`.
- (2026-12-04) A key's face (`ids/key-face.ts`, `faceOfHash`) is a Cameo portrait, Intentic's own avatar engine
  (`src/ids/cameo.ts`): the hash's bytes pick a hair, face shape, eyes, brows, nose, mouth, clothing, palette rows and,
  as often as the art direction says, marks, facial hair, eyewear and jewelry, painted from the hand-drawn layers in
  `art/key-portraits/v1` in the manifest's order. `scripts/write-cameo-art.mjs` compiles that art into
  `src/ids/cameo-art.generated.ts`, so a face draws with no file read and no fetch; edit the art, then run it again
  (`cameo.test.ts` fails while the two differ).
- The daemon names the routes it implements on the `/events` hello frame, and the browser diffs that list against its
  own build, so a route an older daemon lacks shows as a missing feature instead of a 404. The desktop app's folder
  sidecar sends the same frame with `surface: "folder"` and only the few routes it serves, which the browser offers
  and never reads as out of date. (2026-12-07) The hello also names the runtime domains the daemon pushes on
  `runtimeChanged` (`pushes`, every `RUNTIME_DOMAIN_BINDINGS` entry): a page keeps a timer on a read only while the
  daemon it talks to does not push that read's domain (the editor's `floorUnlessPushed`).
- (2026-12-16) Undertakings (`contracts/undertakings.contract.ts`, `schemas/undertakings.ts`) are the daemon's record of
  long work a client started: a runner registration, a batch over devices. A client claims a key (`claim`). A second
  claim of a running key is refused, or joins the running one if the client asks (`join`). The claimant renews its
  lease and reports progress and lines (`report`), and settles the record with a value or a refusal (`settle`). A
  record whose lease runs out is `abandoned`. A settled record is kept ten minutes. Every client reads the records
  with `list` and hears them move on the `undertakings` runtime domain. Reading takes a viewer, writing a
  collaborator; an extension's own token may claim only keys under `ext/<its id>/` (`extensionUndertakingRoot`). The
  editor's operations ledger backs a run with one when its options ask (`record`). Where the work is one request,
  the client names the record on it in `UNDERTAKING_HEADER` (`protocol/headers.ts`) with its lease as the value. A
  route that serves records holds the record while it serves the request, and settles it with the answer, or with
  the refusal worded by `undertakingFailure` under the claim's `failed` sentence. The claimant's own settle after
  that changes nothing. A claim answer carries `serves` only from a daemon that does this, and a client names no
  record on a request to any other daemon, whose preflight would refuse the header.
- (2026-11-28) Attestations: one sandbox's signed word about another, carried in the other's identity document
  (`S2sAttestationSchema`, the identity document's `attestations`). `signAttestation` makes a `sandbox-vouch` under a
  key set for the sign domain `attestation`; `verifyAttestation(attestation, document, { now, trustedIssuers })` checks
  it against the subject's document (one key rotation keeps it) and says `trusted` only for an issuer the reader lists,
  since no issuer is trusted by default. A type this build does not read, `eudi-pid` among them, parses and is kept whole
  but never verifies.
- Every file the daemon keeps says whether it travels in an environment bundle (`carry`, `secret`, `identity` or
  `derived`, `src/state/state-portability.ts`). The contract holds the tables for the two roots other programs read:
  `WORKSPACE_STATE_FILES`, and `AUTH_STATE_FILES` for the auth root of provider logins, secret vaults and trust files.
  `/history` is the daemon's alone, so its table lives there: each stored document declares its class on its own
  definition, and the daemon lists the paths no document claims (`src/store/evolution/history-state.ts` in
  `_sandbox/sandbox`). In the auth root, the owner's restrictions (credential gates, host guards, the privacy shield)
  travel without secrets, and this sandbox's own keys, pairings and the yeses its owner gave never travel. A path no
  entry names keeps the directory's own class: `carry` on the workspace, `derived` on `/history`, `secret` in the auth
  root.
- The oldest daemon the editor supports is declared here, `OLDEST_SUPPORTED_DAEMON` in `src/state/daemon-floor.ts`,
  with a dated line for why it is that release. The editor reads a daemon's version off the head of the hello's
  `build` (`<version>:<mtime>`) and draws a single "needs an update" page below it. The floor's test freezes the fields
  every `/events` frame requires, since a field made required later is one a daemon at the floor leaves out.
  (2026-12-21) A raise is announced before it lands: `NEXT_DAEMON_FLOOR` names the floor the next raise will set
  (undefined while none is planned), and `daemonSupportEnding` is true for a released daemon today's floor serves and
  that one will not. The editor's update card then says support for that version ends soon, and the platform's admin
  digest counts who the raise would strand. How many active sandboxes run each release is the platform's
  `admin.versions`; which compat-tagged branches a floor retires is `_tools/scripts/release/compat-floor-plan.mjs`.
- `settings.agentDomain` reads the execution-domain policy; `settings.setAgentDomain` requires the owner's bearer,
  never a panel, agent or control token. This policy is stored in the daemon's auth root, not in the agent-writable
  settings manifest. Its rollout default remains `root`; a daemon build whose execution boundary is incomplete
  refuses activation of `unprivileged` even for the owner, rather than promising protection it cannot enforce.
  A turn refused for an unsupported or unreadable protected policy carries `agent-domain-refused`, an admission
  refusal: its queued words remain owed, not consumed as an executed failure.
- Some rules live here as code, not only shapes, because both ends must reach the same answer. The main one is
  whether an account can serve a turn: `serviceStates` in `src/models/plan-pools.ts` turns a revoked sign-in, a lost
  seat, a translator bench, every refusal still standing, the plan limits and the models its plan includes into one
  `AccountState` (`ready` · `spent` · `blocked` with its `fix` · `unknown`; `plan` is the fix for a model other accounts
  of the provider run and this one's plan lacks), and `fleetCapacity` folds a provider's accounts into one answer per
  model (`serving` · `spent` until when · `unknown`), leaving out the accounts whose plan lacks it. `SPENT_UTILIZATION` is the only spent line. The daemon and the editor both
  run it, on the same account rows and the same refusals on file (`ProviderRefusalsSchema`, every refusal per provider),
  at an instant the caller passes, the sandbox's clock: nothing in the rule reads a clock of its own. Every reading is
  first taken as it stands at that instant (`factsAt` / `usageAt` in `src/models/verdict/current-windows.ts`), so a window past its
  reset reads lapsed whoever re-read it last; `capacityValidUntil` says when the clock alone next changes the answer.
  (2026-11-19: the daemon lapsed windows as it read its store and the rule did not, so a window holding the facts it
  had been sent judged a pool spent, "back at 12:00", at 12:05 while the daemon judged it ready; rejected, a rule that
  is only the same on both sides when both happen to hold readings of the same age.) Readings are grouped once by the
  reader (`allowanceGroups` in `src/models/allowances/`, producing `AccountUsage.groups` in
  `src/schemas/providers/allowances.ts`): each group names its model scope (`gates`), its windows are ordered
  longest-first with stable ids (`plan:5h`, `plan:7d`, `plan:7d:opus`, `3p:7d`, `gemini:7d`), each carries `within`
  naming the window in the same group it spends into (`nestGroup`), and `periodSeconds` is stated only where the
  provider gave a length (absent means unknown, never guessed). What the rule needs to know about a window or a refusal
  is resolved once, where it is known, and carried as data: `windowPeriod` reads only `UsageWindow.periodSeconds`
  (`namedPeriod` stays only for readers whose provider answers with a word and for pre-group readings), and which
  window a spent allowance's instant is the reset of, or that it is none the reading published, is resolved by the
  daemon's ledger as it files the refusal (`ProviderRefusal.pool`, `poolUnpublished`; `refusedPoolOf` in
  `src/models/verdict/refusal-verdict.ts`). Stored keys and pre-group readings cross the wire and are looked up through
  `AccountUsageWireSchema`, `usageEventGroups` and `windowFor` / `legacyWindowId`. Only a refusal filed without `pool`
  or `poolUnpublished` is still matched against each reading's resets as it is judged (`refusedInstant`). (2026-11-19:
  both were worked out again on every judgement, in the daemon and the browser, and a Codex refusal matched against a
  reading taken after the fact held every model for four days; re-inferring on each judgement was rejected for that.)
  `ProviderCapacitySchema`
  (`src/schemas/providers/capacity.ts`) is the daemon's judged picture of one provider: every fact, each account's
  verdict with no model named, where a turn naming no account runs, whether the provider itself is failing, and that
  instant; `usage.capacity` answers it and the opt-in `/events` `capacity` frame pushes it as it moves.
- So is which lane the board files a conversation in and what of a fleet calls the person (`src/models/agent-standing.ts`,
  `src/models/agent-lanes.ts`, `src/models/board/places.ts`, moved from the editor on 2026-10-16). The daemon runs them
  over its roster and sends each card where it belongs, `board` (`src/schemas/agent-board.ts`): its lane, whose card it
  rides under and what it asks of that card. The web and the phone draw it, and the web runs `placesOf` itself only for
  what the daemon has not said: a draft, a press still on its way, a sandbox older than the field. (2026-12-21) Before,
  each client folded the board by its own copy of the rules, and the phone's had missed four changes of them. The daemon
  counts `GET /agents/attention` by `fleetAttention` (the Attention lane's cards plus held wakes, and the turns producing
  something), which the desktop app's status bar reads through `ic sandbox attention`, so the bar and the board cannot
  disagree. Which of the calls are one reader's is `callsFor`, by the people on the card (`src/schemas/agent-people.ts`
  `heardBy`). Whether a conversation carries on by itself, and when, is one field the daemon derives on every card,
  `next` (`src/schemas/agent-next.ts`): the lane, the card's corner and the chat read it rather than the hold, the queue
  or an answer it came from (2026-10-20).
- So are the rules the daemon and a device must agree on about the owner's machine. `src/policy/devices/device-tools.ts`
  is the catalogue of their tools, a row each: what a computer's tool does (reads, writes, may lose something), where its
  arguments carry a program and how that is read (`src/policy/device-programs.ts`), whose words it answers with, how long
  a call is waited on, and which of its arguments the audit log shows, everything else being logged as its size. The
  phone's and the browser extension's tools have rows too, for whose words and what they type. The machine builds its
  tools from these rows and the daemon judges calls by them; a tool with no row (a newer device's) is outside content,
  waited on to the ceiling, and logged with none of its arguments. (2026-12-21) Before, these were five tables and two
  sets, and an argument nobody had redacted was logged as it came.
  `sandboxPowerCommands` in `src/policy/sandbox-power.ts` recognises a command that starts, stops or replaces a
  sandbox, or (2026-10-13) changes what an Intentic OS machine boots (`ic os …`, `bootc`); `screenTrustCommands`
  beside it (2026-12-07) one that would trust a sandbox with the owner's screen (`ic os screen allow … --trusted`, or
  any program naming `screen-allowed.json`), and `deviceGrantCommands` one that would hand a sandbox this computer's
  game controllers or KVM (any `ic os devices allow …`, or any program naming `devices-allowed.json`), both of which the
  machine agent refuses whatever its switches. The rules `ic`'s Rust must
  agree with are here too, each pinned to it by a golden file under `golden/`: the update probation policy
  (`src/state/update-probation.ts`), the one shape of `restart-intent.json` (`src/schemas/restart-intent.ts`), the
  answer of `ic sandbox swaps --json` (`src/schemas/device-swaps.ts`), and what `ic os status --json`,
  `ic os update --check --json`, `ic os screen status --json` and (2026-12-07) `ic os devices status --json` answer, with the argv of every `ic os` verb and the
  bar's DOM events, the focused window's sandbox among them (`src/schemas/intentic-os.ts`).
- [Device stack routes](src/contracts/device-stacks.contract.ts) and their [schemas](src/schemas/device-stacks.ts)
  cover compose projects on a paired computer. The service listing optionally includes ports, restart policy, exit
  code and start and finish times. The `stacks-inspect` feature adds five GET routes beside the stack's logs.
  `stats` samples running services and `config` reads compose files and environment variable names. `files`, `file`
  and `diff` require a compose service, and the two file reads require an absolute path inside its container.
- What each capability kind is lives in one table, `CAPABILITY_KIND_TRAITS` in `src/policy/capabilities/capability-kinds.ts`
  (2026-11-23): its Map group, whether a reach can hold it back, whether it is a signed-in account, a sandbox browser
  profile, a mounted credential, a turn-start mount, a peer, a tunnel or a model provider, whether its id names an MCP
  server, and whether its tile is a catalog entry or a contributed card. `isSignedInAccount`,
  `REACHABLE_CREDENTIAL_KINDS` and `MCP_SERVER_MINTING_KINDS` read it, as do the daemon's and the editor's kind lists,
  so a new kind is one row the compiler makes complete.
- Which build a sandbox is, and every comparison between two of them, is `src/state/sandbox-build.ts`: a pending
  rebuild, runner parity, and (2026-10-20) whether a swap landed. `/info` reports what answers (`running`: the build
  and when its daemon started), and `swapVerdict` says landed, came back unmoved, or still waiting. A page used to
  tell an update by the version moving, which a checkout build (always 0.0.0) never does.
- (2026-12-09) Applying an approved environment without a restart is spelled here for every side: the `apply` op
  (`schemas/devices.ts`), the `live-apply` device feature (`schemas/hosts.ts`, `golden/ic-features.json`), the
  `apply` verb in `policy/sandbox-power.ts` (it stops nothing), the daemon's `liveApply` verdict and the `live` flag on
  the rebuild wait (`schemas/environment.ts`), and the marker ic leaves in the container at `LIVE_ENVIRONMENT_PATH`
  (`LiveEnvironmentSchema`), which the daemon reads as the overlay the container now runs.
- Who reaches a route is decided here once for both sides: `memberRefusal` in `src/protocol/member-reach.ts` reads a
  route's floor and a guest's list off its `RouteMeta`, the daemon's bearer middleware refuses with it, and the editor
  asks it before sending, so a request the daemon would refuse is never sent and the two cannot disagree.
- The shipped safety policy (`src/policy/safety-policy.ts`) tells the judge that a secret reference becomes its real
  value before a command runs, even inside text that reads like documentation, and to decide by where the value goes:
  a host on that secret's own list is ordinary use, anywhere else is sending a credential out.
- What a credential looks like is decided here too: `CREDENTIAL_ISSUERS` in `src/policy/credential-material.ts` (each
  issuer's prefix and token body, as data) and `SECRET_REFERENCE` in `src/schemas/needs.ts` (the `{{secret:name}}`
  pattern, non-global, so each site that scans derives its own `/g` copy). The terminal output filter
  (`@intentic/output-cleaners`) imports only node builtins and keeps copies of both; the daemon's
  `src/secrets/terminal-masking-parity.test.ts` fails when a copy parts from these.
- `./documents` is the vocabulary stored files evolve by, shared by the daemon's stores and an extension's own files
  (`sandboxDocument`): guarded, pure conversions of raw JSON that settle on their own output, the passthrough that
  keeps what a build does not know on its writes, and `readDocument`, the one read every store makes of a file (JSON,
  conversions, parse, whole or one entry at a time), whose problems carry a `reason` a reader matches on.
- What counts as a result is decided here: `deliverableKindOf` in `src/text/documents.ts` names a Word, OpenDocument
  (text, sheet, slides), RTF, PDF, PowerPoint, Excel or HTML file a person opens rather than reads as code, and
  `producedDocumentPaths` lists the ones a conversation's calls recorded writing. The chat draws its document chips by
  the same rule, and the daemon serves those paths' bytes to the conversation's owner, a guest included, on the strength
  of that list (`agents.documents`, `GET /agents/{id}/documents/raw`), so a path named only in prose never counts.
- The sandbox's own transcript notices (a land, a memory hold, a renewal, a stop) keep their English sentence in
  `text`, which older editors, stored records and agents reading their own history go on reading, and carry
  `noticeCode` beside it: which notice it is and the facts it was worded from (`src/events/sandbox-notice.ts`), so the
  editor says it in the reader's language and audience. On the wire the code is any string; `SandboxNoticeSchema` is
  the typed list a reader decodes with, and a code it does not know draws `text`. (2026-09-29: a closed enum was
  rejected, since the editor parses every answer with its own schema and one newer code would fail the whole page.)
- What a runtime's own extensions show has one lane, whichever runtime ran them (`src/events/agent-ui.ts`). An
  `agent_status` frame is a keyed status entry (text, or null to clear it), a turn fact that replays to a late joiner and
  is gone when the turn ends. An `agent_notice` frame (level `info` · `warning` · `error`, text, optional `source`) folds
  into a `notice` row carrying `agentNotice`, so a reopened chat still says it. A dialog an extension opens is not part of
  this lane: it rides the ordinary `question` card. Pi's extension UI and the Claude Code loop's informational lines
  feed it today. (2026-10-04: a widget kind of its own was rejected: a widget's lines are a status entry's text, and
  nothing yet draws a placement beside a composer.)
- `StatePlanSchema` and `StateStatusSchema` are what `ic` reads by field name: the update pre-flight's line (embedded
  verbatim in the staged-update marker) and `/health`'s `state`. So are `UpdateOutcomeSchema` and
  `PreparingUpdateSchema`, the files `ic` writes beside an update for the daemon to read. `golden/` holds an example of
  each, which the contract's tests keep current and ic's Rust tests parse or produce field for field.
- `/health` is served raw, and its shape is `DaemonHealthSchema` (`src/schemas/system.ts`); every reader outside the
  daemon (the platform's hosted gate, the editor's recovery screen, the onboarding lane) parses it with
  `DaemonHealthReadingSchema`, where any field may be missing or of an old shape. `ic` reads it in Rust and keeps its
  own loose reading of `boot`, `state` and `announce`. What the machine agent prints for a bring-back, and so what
  the editor reads off the desktop app's `intentic:project` event, is `src/schemas/project-bring-back.ts`.
- One reading each of three small grammars every tier parses: `src/protocol/sse.ts` is the WHATWG event-stream parser
  (CRLF, CR or LF; data lines joined; `event`, `id`, `retry`) with the idle window a daemon stream ends after;
  `globMatcher` in `src/policy/search-globs.ts` matches a "files to include" glob as Bun.Glob does, so the daemon and
  the desktop folder server admit the same files; `compareVersions` in `src/state/versions.ts` orders versions as
  semver does, a release above its own prereleases.
- `src/protocol/stream-mux.ts` is the wire of the editor's socket of channels (`GET /system/mux`, 2026-12-15): what
  each side sends, the binary body frame, and the limits both ends hold.
- The wire no oRPC route carries is defined by the Rust crates that speak it (`_sandbox/netd/crates`): `tunnel` (the
  `/tunnel/v2` door, its headers and lanes, the stream multiplexer, close codes, liveness, ALPN and the transports an
  edge declares; what the daemon announces as its transfers is `protocol/tunnel-bulk.ts`, held to the edge's reading by
  the shared `ingress-contract.fixture.json`), `browser-wire` (what a browser sees: the terminal socket and its messages, the browser view
  socket's messages and picture tags, netd's vitals, the WebTransport path, the edge's verdict) and `netd-wire` (netd's control socket with Node, its env vars and its patience). The
  vitals are read at the package root: `protocol/vitals.ts` gives `VITALS_PATH` and `parseVitals`, which reads any
  other body (an older sandbox's 404 from Node) as undefined. Their tests
  write TypeScript and a JSON manifest each into `src/netd/generated/`; `src/netd/browser-wire.ts` and
  `src/netd/netd-wire.ts` are the entries to them, and `wire-manifests.test.ts` holds every value TypeScript restates
  to those manifests.
- `contract.lock.json` is every exported schema as canonical JSON Schema, plus those three manifests under `wire:`
  names, so a changed tunnel header or a gone control message is a shrink like any other, plus who reaches each route
  under `access:METHOD /path`: every reach field of its `RouteMeta` with the default filled in (`routeAccess`). A
  field is recorded even when a route leaves it out, so a lowered floor or a new `guest`, `agent` or `panel` grant is a
  changed value, which counts as a shrink, never as growth that passes. The lock test names the route and the field
  that moved. It is `merge=derived` (`.gitattributes`): no land carries a copy of it, and the repository's fixers
  (`_tools/scripts/verify/fixers.mjs`) write it again in the tree a land writes contract sources into, so two
  conversations that both moved the contract never conflict on it. By hand, from source with no build first:
  `pnpm --filter @intentic/sandbox-contract lock`. `src/state/contract-lock.test.ts`
  fails while the lock and the schemas disagree. `_tools/checks/contract-shrink.mjs` fails CI for a pushed branch
  that shrinks it with no commit declaring the break (`type!:` or `Breaking-Note:`); nothing checks the push itself. It also
  compares the doors whose far end lags in the field (machine agent, phone, browser extension, runner, netd wires) with
  the last release tag, where no declaration lets a shrink through (`_tools/checks/lib/release-doors.mjs`).

The cold-session trim (an engine experiment since 2026-12-19, no longer a setting) and optional usage stamps
(`coldTrimArm`, `coldTrimmed`) support comparing eligible Claude Code follow-ups. `SavingsReport.coldTrim` holds
the reading when either arm has samples. The hot-set experiment and the usage stamps
`toolHotSetArm` and `toolLookups` (a turn's ToolSearch calls) do the same for which of the daemon's own tools stay
loaded; `SavingsReport.toolHotSet` holds that reading. The on-demand guidance experiment and the usage stamps `guidanceOnDemandArm` and `guidanceOnDemandCohort` (the treatment's
revision) do the same for whether the guidance says a rarely needed capability in full or in one line pointing at the
intentic skill. `capabilityUse` says which of those capabilities a turn reached for, with its calls, failed calls and
lookups before the first call that worked; `SavingsReport.guidanceOnDemand` holds the reading: its saving on a
conversation's first request (`firstPrompt`), and its price judged over the conversations that used one. Usage rows
carry `actor`, which names a spawned child's parent, so the experiments whose arm a child takes from its root count the
root and its children as one sample. Guidance now has one form containing tools, environment facts, boundaries and owner settings. Historical usage rows retain `guidanceLeanArm` and `guidanceChars` from the retired experiment. The context prune experiment decides which Claude
Code conversations get a tool for clearing tool results from their own context; `contextPruneArm` stamps the arm and
`contextPrune` what the turn's prunes did: calls, results cleared, estimated context before and after, and fallbacks.

New sandbox settings store no `roleSetups` map: every model job runs on its suggested Low, Medium or High setup, the
sandbox's own from `CORE_MODEL_ROLES` (`src/models/model-roles.ts`), an extension's from its manifest's
`contributes.modelRoles` (`contributedModelRole`; the daemon serves both, `GET /settings/model-roles`). A job's id is
an open string (`ModelRoleSchema`), so `AgentTurn.job` and a saved map name an extension's job like the sandbox's own;
`runRole` beside `job` keeps its closed list (`RunRoleSchema`, frozen), which far ends in the field read, and `jobFields`
picks the field a job rides in.
The names are older than the words on screen: a "model role" is a job, a "setup" is a rung of the model ladder, and
`roleSetups` maps jobs to rungs. The stored keys keep their names, since a renamed key would be lost on every save
by an editor and a daemon of different releases.
A role's conversations are a job too (2026-12-23): `role-<id>` (`roleJob` in `src/schemas/roles.ts`), listed beside the
jobs as `worn` in the same answer, never among them, since a role is suggested no setup: on none, the ordinary state, it
leaves the model to the chat. `Role.models`, the list each card held until then, is superseded: one sent with a save, or
found on a card as the daemon starts, is moved onto a setup (the daemon's `roles/role-setup.ts`), and a card keeps
running on its own list only while all 20 setups are taken.
Saved `roleSetups` maps stay as written, including jobs left off, empty maps and the choice for a job whose extension
is off; connecting an account fills the preset model lists without requiring a placement step. The six jobs the table
held for extensions until 2026-11-26 stay recorded as they were (`EXTENSION_ROLES_BEFORE_CONTRIBUTIONS`,
`ROLES_BEFORE_CONTRIBUTIONS`), for the editor against an older daemon and for the 2026-10-12 settings conversion.

A preset's list comes from `PRESET_SEATS` (`src/models/model-setups.ts`): one row per provider naming the line it runs
there (or one `exact` release) and the effort, in try order. Low and Medium lead with the providers whose access is `free` (Devin, Google), High
with Claude and Codex. Grok, Meta and Z.ai stand one rung below what their names say (`MAKERS_A_RUNG_DOWN` in
`src/models/model-order.ts`, with the scores behind it), so High names them only where no stronger subscription is connected. A sandbox with free sign-ins alone gets Medium's models after High's own. A model whose id says
`slow` is suggested only on Low, and only where its provider lists nothing quicker there.

An entry with `latest` runs the newest version its provider lists in the line of its `model` (`latestInLine` in
`src/models/model-order.ts`), which stays a real id for a reader that does not know the field. The line is read off the
id. A vendor that renames one (Google's Flash became Helium) is a row in `RENAMED_LINES`. Suggested entries carry it,
so a preset someone edits goes on following releases. `followLatest` resolves a list for a run and `withLatest` for a
page that edits it.

A job's rung is also the owner's switch for what starts unasked (2026-12-21). The served jobs carry `on`, the rung each
is on now (`withPlacements`, read by `jobOnLadder` in `src/state/fixes/job-on-ladder.ts`), and the daemon starts an extension's
job on a problem it found without a press only while that says one
([`extensions/problems/`](../../_sandbox/sandbox/src/extensions/problems), which holds the rule and its bounds). A job
under "Not assigned" waits for a press. That covers Issues & PRs, Product health and a branch failure on the Pipelines
board; main's CI repair, a second job of Pipelines that was a setting of the extension's until then, starts by its own
policy and reads the same switch. An extension may arrange a job it declares itself, and no other
(`POST /settings/model-roles/own`, `withOwnJobPlaced`): beside another of its own jobs, for a job split out of that one,
or off the ladder, to carry an off switch it used to keep itself.
(2026-12-14) An entry (`ModelPinSchema`) may name the `account` that pays; absent, as in every list written before, it
runs on the account with the most room. `readyChain` drops an entry whose account is gone wherever the caller read the
provider's accounts (`ModelSource.accounts`), and its capacity is judged on that account alone (`rungAccounts`), so a
named account that is spent or blocked opens the next entry instead.

A plan reply's optional `feedback` holds execution instructions on approval and revision requests on rejection.
A hand-off notice's optional `reason` explains a fallback. Tool status `interrupted` closes calls that never returned
before their turn ended, including nested calls and cards recovered after a restart.

## Imports

Import a name from the module that declares it: `@intentic/sandbox-contract/<path under src, without the extension>`,
for example `import { AgentSchema } from "@intentic/sandbox-contract/schemas/agents"`. The package's `./*` export maps
every such path to `src/` under the `@intentic/src` condition and to `dist/` otherwise, beside the older named subpaths
(`./time`, `./sse`, …). The bare `@intentic/sandbox-contract` is for what `src/index.ts` defines itself:
`sandboxContract`, the route tables and lookups bound to it, and the container paths it re-exports for extensions.
(2026-10-16: the barrel re-exported nearly every module and was edited by every change that added one; it is being
retired, not kept as a convenience.)

`scripts/subpath-imports.mjs` rewrites barrel imports to that form. It resolves each name to its declaring module with the
TypeScript checker, splits an import per module, keeps `type`, aliases and the file's quote style, and also moves
`import("…")` destructurings, `jest.mock`/`mock.module` factories and generator templates whose names all come from one
module. Whatever it cannot place it lists as a site for a person. On a branch that conflicts with the rewrite, take
the branch's side of each import conflict and run it again over what the branch touched; it reads the declaring modules,
not the barrel, so it still places names the slimmed `index.ts` no longer re-exports:

```sh
node _shared/sandbox-contract/scripts/subpath-imports.mjs --dry-run <dirs or files>   # what would change, and why not
node _shared/sandbox-contract/scripts/subpath-imports.mjs <dirs or files>             # rewrite
node _shared/sandbox-contract/scripts/subpath-imports.mjs --check <dirs or files>     # exit 1 if anything would change
```

`sandboxContract` annotates each group with `typeof <group>Contract`, so the declaration emitter preserves the imported
type instead of expanding every route into `src/index.d.ts`. `scripts/write-aggregate.mjs` generates both the annotation
and the value entries. A group's own declaration can still exceed TypeScript's serialization limit (TS7056). A schema
that is the output of several routes, or that carries a large nested shape, is named with an interface and annotated
`z.ZodType<T, T>` (`schemas/agent-press.ts`, `schemas/metrics.ts` `StorageReport` and the checkout shapes). An alias of
`z.infer<…>` does not help, since the emitter spells the alias out anyway. (2026-11-03: the per-conversation storage
rows tipped it; naming `StorageReport`, which two routes spelled out whole, gave the room back. Folding three presses
into one `pressCheckout` route was not enough on its own.)

The lock (`src/state/contract-lock.ts`) walks every module of `src/` (`src/state/contract-modules.ts`) rather than the
barrel's namespace, and refuses two modules exporting different schemas under one name. `scripts/write-aggregate.mjs
--check` holds `sandboxContract` to the files in `src/contracts/`.

## The app's addresses

`./app-routes` (`src/app-routes/`) is the one place an address of the editor is spelled. `app-pages.ts` names every
page once (`chat`, `agents`, `agent`, `workspace`, `sandboxSettings`, `account`, …) with its path pattern, and `page.*`
makes a link to one: a page and its values, not an address. `paths.ts` says where a link is drawn and writes its
address: `/s/<sandbox>/<page>` inside a sandbox, `/home/<sandbox>/<page>` in Home's frame (`/home` alone is Home),
the top pages (`/login`, `/invite/:token`, …) by name, and the desktop app's own face (`localPath`) by its own table;
`parseAppPath` reads one back. `legacy.ts` reads the addresses from before frames (`/agents/<id>`, `/sandbox/models`,
`/settings/billing`) into the page they meant, so an installed app, a push message or a bookmark that holds one still
lands; `legacyPathOf` writes that old form for a reader that only knows it (the Android app's native screens).

`sandbox-segment.ts` says how an address names its sandbox: by its name's words and the last six characters of its
platform id, `/s/intentic-zi4n3i/agents`, with more of the id only when another sandbox the reader lists ends the same
way. The id's tail is the key and the name is not read back, so an address from before a rename still opens the sandbox,
and a whole id (an address from before 2026-11-05, the daemon's push) is read too. `sandboxSegment` writes one from the
reader's list and `sandboxOfSegment` reads one against it; the editor does both in `lib/routes/links.ts` and writes an
address that names its sandbox any other way again in its current form.

The editor's router is built from this table, the daemon's push messages and the desktop app build their links with
it, and an extension gets the same constructors as `api.links`. `_tools/checks/route-literals.mjs` refuses an address
typed by hand anywhere else. (2026-11-04: which frame a page was drawn in lived in session storage, so Back, a reload
and a shared link could each show something else; the sandbox and the frame are now in the address.)

## Key files

- [src/index.ts](src/index.ts) — `sandboxContract`, the route tables derived from it, and every public export.
- [src/protocol/route-meta.ts](src/protocol/route-meta.ts) — the per-route policy fields and their defaults.
- [src/protocol/raw/raw-routes.ts](src/protocol/raw/raw-routes.ts) — every route the daemon serves outside oRPC, and `rawRouteUrl`.
- [src/protocol/routes.ts](src/protocol/routes.ts) — route naming, `streamOf` for streamed routes, and the route list a daemon advertises.
- [src/app-routes/app-pages.ts](src/app-routes/app-pages.ts) — every page of the editor and its path pattern, and the `page.*` link constructors.
- [src/app-routes/sandbox-segment.ts](src/app-routes/sandbox-segment.ts) — how an address names its sandbox (`intentic-zi4n3i`), written and read back.
- [contract.lock.json](contract.lock.json) — the committed fingerprint of the wire surface.
- [src/webext/index.ts](src/webext/index.ts) — a narrow entry point, one of several that keep small bundles off the barrel.

## Commands

```sh
pnpm --filter @intentic/sandbox-contract lock   # rebuild, then rewrite contract.lock.json
pnpm --filter @intentic/sandbox-contract test
```

Storage reports include optional current history-volume admission figures and per-repository HEAD checkout estimates.
A `sandbox-disk-low` error turns a new checkout's turn away before the model runs; it stays held for a person to resend
once space is available, rather than retrying automatically as a workspace-setup hold does.

Git reads and mutations accept an optional `view` selecting a session worktree or a repository's branch checkout.
`git.viewChanges` advertises this support so an older daemon cannot silently apply scoped writes to shared `/work`.
File mutations carry the same selector; working diff URLs encode it as JSON.
