// Protocol version matched by engines.intentic at load and reported as IntenticApi.apiVersion.
// It moves when the API's own members change, an addition in a minor and a removal in a major, and surface.json dates each
// member to its version (README, "Recording a version"). A change to @intentic/sandbox-contract alone needs none: until
// 2.89.0 one did, so the entries below also cover the wire (`wireExports`).
// 2.35.0 lets a command declare its shortcut as a Mac spells it: `mac` beside `keybinding` in `contributes.commands`,
// approved at install as a power of its own (a second chord the extension claims). Without one a Mac uses `keybinding`,
// as before; with one, a Mac binds `mac` instead. Whichever is declared, a Mac's text field keeps the chords it answers
// itself (⌃A, ⌃K, ⌥←, ⌘⌫). Additive: a manifest without `mac` is unchanged. The recorded surface grows the manifest
// schema.
// 2.36.0 records settings choice labels and explanations alongside the Mac shortcut schema.
// 2.37.0 adds the kit's own day and time fields, `DatePicker` and `TimeField`, in place of the browser's date popup and
// hour spinner. Additive.
// 2.38.0 tells a run button whether the model it would spend has allowance: `api.models.allowance(selection, now)` answers
// when a spent allowance reopens, by the rule the composer's Send books by, and `pick({ schedules })` has the panel's verbs
// say when a run on such a model starts. The kit's `useAgentRunPick` reads it as `spent` and `booking`, and
// `<AgentRunButton>` draws the press as the time it starts. Additive. The recorded surface grows `modelsApi`.
// 2.39.0 lets a view start an agent the board shows from the press: `api.chat.launchAgent(card, start)` opens the agents
// board at once with a dashed card standing in for the agent while `start` runs, hands over to the agent's own card when
// `start` answers with its id, and says a refusal on the card. Additive. The recorded surface grows `chatApi`.
// 2.40.0 lets a view start an agent from a branch while the shared workspace stays on its main line:
// `api.chat.composeFrom({ repo, branch })` opens a new chat whose private copy is cut from that branch. Additive. The
// recorded surface grows `chatApi`.
// 2.41.0 gives a view the app's pages to link to: `api.links` holds a constructor for each (the editor's own table,
// @intentic/sandbox-contract/app-routes), and `api.navigate` and `api.href` take the link one makes, drawn in the frame
// and the sandbox the reader is in. A path is still taken, deprecated: read as an address from before the editor's
// frames, it opens where a link to its page would. Additive. The recorded surface grows `api`.
// 2.42.0 grows a capability card's fields and test: `signIn` (`google`, `microsoft`) fills a refresh token from a sign-in
// button, `refreshToken.deviceCode` declares the device-code sign-in a `microsoft` one runs, `connection` answers a field
// by picking an existing connection, `keyValue` draws one as name and value rows, `keyRequest` has the sandbox keep a
// private key and show its certificate request, `probe.oauth` takes the `client_credentials` grant too, and `probe.ok`
// names where a 200 answer says it worked. Additive. The recorded surface grows the manifest schema.
// 2.43.0 names the signed-in user's trust tier `api.sandbox.tier()`. `role()` answers the same and is deprecated until
// 3.0.0: personas were renamed roles. Additive. The recorded surface grows `sandboxApi`.
// 2.44.0 versions the slice of @intentic/sandbox-contract an extension may read: `EXTENSION_WIRE`
// (@intentic/extension-api/wire) names the bare package and the subpaths an extension may import, and the lint and
// `intentic-kit-check` refuse any other. Additive. The recorded surface grows `wireExports`: each allowed subpath's export
// names and a digest of its zod schemas, so a schema an extension parses cannot change without a new entry.
// 2.45.0 records app-routes' `returnPath`, which validates a sign-in destination as a path on the editor's origin.
// 2.46.0 records the routed conversation prefix and account routing fields in the agent and subagent schemas.
// 2.47.0 records the listener protocol's reliable delivery: `id` on a /deliver body (a gateway posts one reply id once),
// `features` on a gateway's status (`DELIVER_ID_FEATURE`), and the dispatch key header (`LISTENER_DISPATCH_KEY_HEADER`)
// a gateway names a retried message by. Additive: each is optional, and an older side ignores it.
// 2.48.0 records the automations wire's webhook signature schemes (`WEBHOOK_SIGNATURE_SCHEMES`, `WebhookSignatureSchema`,
// `WebhookSignatureSchemeSchema`) and its `carried` run outcome, and the keyring wire's `isVaultKey`. Additive.
// 2.49.0 lets a cli card declare the outward actions it performs (2026-11-25): `broker.actions` names what a request
// through the credential gateway does (method, path, and where it names its channel and content), and `commandActions`
// what a command of the extension's own does (`whatsapp send`). The sandbox classifies, records and holds them to the
// owner's action rules (`<card id>.<action>`) from these, and Guardrails offers the enabled extensions' actions; it
// matches no provider's address or command itself any more. Additive. The recorded surface grows the manifest schema.
// 2.50.0 gives an extension's own code four primitives the daemon's engines had to itself (2026-11-26), each a power its
// manifest declares under `permissions` and the daemon refuses undeclared: `api.events` hears a run end in a conversation
// it started through POST /agent with its own token (`run`) and whether any agent turn runs (`activity`); `api.work.hold`
// keeps the sandbox awake and an update or restart waiting while work is in flight (`work`); `api.exec` runs a command
// under a workload class (`exec`: `command`, or `toolchain`, queued with the sandbox's builds); and an automation whose
// target is `{ kind: "extension" }` fires a handler the backend registers with `api.automations.onFire` (`fires`),
// under the scheduler's admission, holds and journal, handed over late when the backend was down. A declared process gets
// the first three. Additive: a manifest without them is unchanged, and `fakeExtensionApi` models each. The recorded
// surface grows `serverApi` and the manifest schema, and the wire's automations schemas (the new target).
// 2.51.0 (2026-11-26) lets an extension declare a watch kind and answer its check: `contributes.watchKinds` names each
// kind (its id, label, the sentence a source of it reads as, and its parameters as fields the composer, the
// `automations` command and the approval card draw and saving checks), and `api.checks.serve(kind, handler)` answers one
// check (`WatchCheck`: the parameters, what the last pass saw, and the credential-gateway addresses of the extension's own
// cards the kind names) with a pass and what it saw, or what it is still waiting for, reached from the daemon's
// automations engine alone through the backend host's door. `contributes.automationTemplates` takes every field the
// daemon's own templates carry (a `once` or webhook trigger's fields, `tz`, `afterSessions`, a watch's `source`, `fireOn`,
// `until` and `target`), so any template can be an extension's. The npm and GitHub release kinds left the daemon for the
// connectors extension, under the same ids. Additive: a manifest without them is unchanged, and `fakeExtensionApi`
// models `check`. The recorded surface grows `serverApi`, the manifest schema, and the wire's automations schemas (an
// open watch source, the catalogue's `watchKinds`).
// 2.52.0 (2026-11-26) lets an extension declare the jobs it starts agent runs for, `contributes.modelRoles` (an id, a label,
// an explanation, an icon and the setup it is suggested), which the owner puts on a model setup in Sandbox ▸ Agent ▸
// Models beside the sandbox's own; the daemon serves both (`GET /settings/model-roles`), and `job` on POST /agent and
// `api.models.agentRun(role)` take any job's id, the sandbox's own or one an extension declares (`runRole` keeps its
// closed list beside it, which every sandbox reads). The pipelines,
// deployments, maintenance, documentation and acceptance extensions declare the jobs the core's table held for them, under
// the same ids. And a card's `commandActions` entry says who decides its rule, `gatedBy: "sandbox"` (the command guard,
// the default) or `"backend"` (the card's backend, which asks the outward-action door), and what it comes to while no
// rule names it, `unruled: "allow"` (the default) or `"hold"`; `selfGated: true` is deprecated and read as the two
// together. Additive: a manifest without them is unchanged. The recorded surface grows the manifest schema and
// `contributes`, and the wire's agent schemas (`job`, an open id).
// 2.53.0 (2026-11-26) gives an extension three doors the core kept to its own features. `contributes.publicRoutes` declares
// routes anyone on the internet may call at /door/<id>/<path>, each a power the owner approves, and the daemon hands a
// call to `api.publicRoutes.serve` only once its own protections passed it (the body's size, a per-minute window and a
// daily ceiling, an automation's allowed origins or its door key, a proof-of-work challenge, a provider's signature over
// the body with a sandbox secret the extension never sees, a redelivery answered without it), with what it checked
// (`PublicRouteVerification`). `api.caller(request)` says who a request through `/x/<id>` comes from, as the daemon
// verified them (a person with their tier, areas and the folders those come to, a panel, a program, another extension,
// or nobody on a sandbox without sign-in), read off an assertion the daemon mints for that extension and signs with a
// key only it holds, good for two minutes; `api.daemon.asCaller(caller)` hands it back, and POST /agent then starts the
// turn as that person, held to their access as it stands. And `contributes.listener.strangers` says anyone on the
// internet reaches a source, which holds its wakes to the owner's floor for a visitor or a bug report instead of a team
// chat's. Additive: a manifest without them is unchanged, and `fakeExtensionApi` models `route(path, init, { caller })`
// and `publicRoute`. The recorded surface grows `serverApi`, `daemonApi`, `contributes`, the listener's fields and the
// manifest schema, and the wire's automations schemas (a trigger source's `strangers`).
// 2.54.0 (2026-11-26) lets a card declare what the core read from its own tables keyed by provider name. `channel` on a
// capability contribution says the platform's one-message limit (`messageLimit`, which the approvals inbox counts a post
// against and a gateway reads with connector-runtime's `declaredMessageLimit`), the targets its extension's backend
// publishes an approved post to itself (`publish.target`, a pattern; `api.approvals.publish` receives the post once the
// daemon matched and spent the person's yes, the way `perform` receives an action), and what a publishing turn should
// know about posting there (`posting`). `processors` says where a card sends people's data for the Data protection page
// (its flow, operator, region, third country, hosts and a field naming its server), and `status: { from: "listener" }`
// takes a card's status from its listener's report, with where a pairing code is typed. A public route may require a
// Cloudflare Turnstile token (`turnstile.secret`, a sandbox secret the daemon verifies with, sent as
// `x-intentic-turnstile`), told to the backend as `turnstile: true`. The four the bug intake lost moving onto a public
// door, for any extension: a route's `keyFromBrowsers` (an automation that opts in on its listener trigger,
// `keyFromBrowsers`, lets its key admit a browser whose Origin is not listed), `dailyMax: "none"` on a GET-only route, a
// listener message naming the one automation that hears it (`automationId`), and a held wake named on the dispatch
// stream with the conversation it will run in (`heldWake`). Additive: a manifest, a trigger or a message without them is
// unchanged, and `fakeExtensionApi` models `publish`. The recorded surface grows the manifest schema and the wire's
// listener protocol and automations schemas. The contract's `message-limits` subpath is frozen: nothing reads it but the
// approvals inbox facing an older daemon, and it leaves at 3.0.0.
// 2.55.0 (2026-11-26) tells an extension's agent tools what the turn calling them holds, and lets them act within it, each
// a power the manifest declares under `permissions.turn` and the daemon refuses undeclared. A call's `ToolCallContext`
// carries the turn's `grants` (the sandbox browser accounts it holds, each with the sites it signs in on; the owner's own
// browsers it holds; the cards of the extension's own kinds it holds) and a `ticket` the daemon minted for that call.
// `api.browser.call(context, { account, tool, args })` drives the turn's own signed-in browser for an account it holds,
// through the router and guards the agent's `browser` tools use, held to the page's own tools and the account's own
// sites (`browser`); `api.ownerBrowser.call(context, { browser, tool, args })` calls the owner's browser the turn holds
// through its peer door (`owner-browser`); and `api.jobs.start(context, spec)` files a background job in the calling
// conversation, in a lane of the extension's own, whose work runs in the backend while the agent collects it with `wait`
// and a turn that ended on it is woken by its end (`jobs`). Credentials never reach the extension, and anything the turn
// does not hold is refused. Additive: a manifest without `permissions.turn` and a tool that reads neither field are
// unchanged, and `fakeExtensionApi` models the grants, the ticket, the three calls (`browser`, `ownerBrowser`) and the jobs
// (`jobs`). The recorded surface grows `serverApi` and the manifest schema.
// 2.56.0 (2026-11-26) lets a backend hear CI and write the activity feed, what main's fix agent needed to leave the daemon
// for the pipelines extension. `permissions.events` takes `ci`, and `api.events.onCi(listener)` hears each frame of the
// CI feed as the core's ingestion hears it from a forge (a run that finished, a job that ended, a failed job's frame
// carrying what the forge said of it, `failed`), one frame a batch and an empty batch after a gap in the stream, as the
// workspace's kinds are told. `api.activity.append(row)` writes a row in the sandbox's activity feed as the extension's
// own, through a door every extension token reaches undeclared (`POST /extension/activity`). Additive: a manifest that
// declares neither is unchanged, and `fakeExtensionApi` emits `ci` frames and keeps the rows (`activities`). The recorded
// surface grows `serverApi`, the manifest schema and the wire's CI schemas (the feed's `failed` detail, the forge reads
// a backend asks of the core, main's repair state as it is handed over), and drops the contract routes main's fix agent
// answered from the daemon (`GET /ci/main`, `POST /ci/failures/forget`, `POST /ci/fix`), which its backend answers now.
// 2.57.0 (2026-11-27) lets an extension hear what arrives while a sandbox the platform hosts sleeps. A public route may
// declare `wakes: true` (its only `*` an automation's), a power the owner approves of its own: a call to it at the URL
// `api.sleep.wakeUrl(route, { automationId })` hands out (its wake secret in `?wake=`, the same URL across restarts, to
// paste into a provider's webhook setting) wakes the sleeping machine while an automation on the extension's listener
// provider is on, its sender answered 503 with `Retry-After` until it boots. `api.sleep.beforeSleep(handler)` runs right
// before a hosted sleep under one shared deadline of about ten seconds, and `api.sleep.boot()` says whether the last stop
// was such a sleep and whether a request at a wake door started this boot. The backend and every declared process get
// `api.sleep`, through four doors every extension token reaches undeclared (`/extension/sleep/...`). Additive: a manifest
// or a backend that uses none of it is unchanged, and `fakeExtensionApi` models it (`sleep`). The recorded surface grows
// `serverApi`, the manifest schema and the wire's extension protocol.
// 2.58.0 (2026-11-27) lets a card name the one credential Intentic's servers may hold while a hosted sandbox sleeps, for a
// service that delivers only over a live connection (Discord's gateway). A cli card declares `sleepWatch` (the service,
// its secret field, and a consent switch), and a field may declare `hosted: true`, drawn only on a sandbox Intentic hosts;
// a consent must be such a switch, off by default. Right before a hosted sleep the daemon hands the platform the
// credential of each connection whose owner turned the switch on while an automation listens on the card's provider;
// the platform notes where each message for the bot is and wakes the sandbox, and deletes the credential when it wakes.
// `api.sleep.heard()` answers those notes for the extension's own connections, once. A processor path may sit under a
// `when` over the card's answers. Additive: a manifest that declares none of it is unchanged, and `fakeExtensionApi`
// models `heard` (`sleep.heard`). The recorded surface grows the manifest schema.
// 2.59.0 (2026-11-27) adds a third kind of stranger a listener may declare, `contact` (a sandbox that is not a contact yet
// asking to become one), held to the owner's floor for a contact request, which holds by default; the daemon's own
// `s2s` source (what other sandboxes send) declares it. A trigger source's `strangers` and an agent's needs carry it
// too (a `contact` need, raised when an agent would make or accept a contact). Additive: a manifest without it is
// unchanged. The recorded surface grows the manifest schema and the wire's agents, automations and terminal schemas.
// 2.60.0 (2026-11-28) lets an extension sign as this sandbox and carry out an approval a person co-signed with a passkey.
// `api.identity.document()` answers the sandbox's public identity document (`GET /extension/identity`, undeclared), and
// `api.identity.sign(purpose, payload)` has the daemon sign a JSON record with the sandbox's key, which the extension
// never holds (`POST /extension/identity/sign`, a power declared as `permissions.identity: ["sign"]` and refused
// undeclared): a hybrid signature over the payload's canonical JSON under `ext:<publisher.name>/<purpose>`, answered with
// the domain, the fingerprint and the document whose keys verify it. Rejected: handing an extension a delegated key,
// which the daemon could not take back. The wire grows by the s2s primitives and shapes
// (`@intentic/sandbox-contract/s2s`, `.../schemas/s2s`), so an extension verifies a foreign document and what it signed
// (`verifyIdentity`, `verifyExtensionPayload`, `verifyPasskeyCosign`, and the `attestations` an identity document may
// carry, with `verifyAttestation`) without the daemon. An action item may ask for a
// passkey (`cosign: "offered" | "required"`); a yes given with one hands the performer `ApprovedAction.cosign`, the
// person's assertion over the sandbox, the item and its digest. Additive: a manifest that declares none of it and an item
// without `cosign` are unchanged, and `fakeExtensionApi` signs with a real key set (`identity`). The recorded surface
// grows `serverApi`, the manifest schema, the wire's approvals and extension-protocol schemas, and the two s2s subpaths.
// 2.61.0 (2026-12-01) makes the keyring's sealed boxes post-quantum. `@intentic/sandbox-contract/schemas/keyring` grows
// optional fields only: a box's `suite` and `kem` (hkem/1, X25519 and ML-KEM-1024), the `sealPq`, `inboxPq` and `keyPq`
// beside each X25519 key, and a phone's `sealPq`, with `KeyringPqPublicKeySchema` and its patterns. Additive: a reader
// of the old fields reads every box and key it did, and a box goes hybrid only to a receiver that showed a post-quantum
// key. The recorded surface grows the wire's keyring schemas. 2.61.0 also signs the sandbox's grants post-quantum: the
// same subpath grows `signPq` on `KeyringSandboxKeysSchema` (the sandbox's hsig/1 key, Ed25519 and ML-DSA-87), `sigPq` on
// `SignedKeyringGrantSchema`, `grantSigs` on `KeyringStateSchema`, with `KeyringSignPqPublicKeySchema`,
// `KEYRING_SIGN_PQ_KEY_RE`, `KEYRING_SIG_PQ_RE` and `KEYRING_GRANT_SIG_SUITE`; optional fields only.
// 2.61.0 also moves the sandbox-to-sandbox protocol onto s2s/2: a sandbox's
// keys are an hsig/1 key (Ed25519 and ML-DSA-87) and an hkem/1 key (X25519 and ML-KEM-1024), fingerprinted `isk2:`, and a
// new recovery key is hsig-root/1 (`isr2:`). `api.identity.sign` answers an hsig/1 signature (`{ hsig }`, typed
// `S2sSignature`, which still admits the s2s/1 `{ ed25519, mldsa65 }` an older daemon answered), and the document it
// returns is `SandboxIdentitySchema`, now a union by `v` of the s2s/2 document and the s2s/1 one. `verifyIdentity` and
// `verifyExtensionPayload` verify either version under keys of its own, so a record an extension kept from before still
// checks out. Additive for the names an extension links: every s2s/1 export stays (`hybridSign`, `HybridSigSchema`…),
// beside the s2s/2 ones (`s2sSign`, `s2sVerify`, `SandboxIdentityV2Schema`, `S2sSigV2Schema`…). A schema an extension
// parses was reshaped (the document, the envelope and the session request are unions; fingerprints admit `isk2:`), so
// code reading `document.keys.ed25519` narrows on `document.v` first. The recorded surface grows the two s2s subpaths.
// 2.61.0 also lets a card-less tool server name what a turn must hold before its tools mount: the manifest grows an
// optional `contributes.tools.needs` ("browser", "owner-browser" or one of the extension's own cli cards). Additive: a
// manifest without it mounts as before. The recorded surface's manifest schema hash moves.
// 2.61.0 also carries the directory: `.../schemas/s2s` grows the signed
// directory card (`S2sDirectoryCardSchema`, the `S2S_CARD_*` bounds and the `S2sCard*Schema` parts), the listing
// (`S2sListing*Schema`, `S2S_LISTING_STATES`) and a search (`S2sDirectory*Schema`, `S2S_DIRECTORY_LIMIT_MAX`), and
// `@intentic/sandbox-contract/s2s` grows `signDirectoryCard` and `verifyDirectoryCard`. It also lets a turn and an
// automation fall back on a safety flag: `.../schemas/agent` and `.../schemas/automations` grow an optional
// `safeguardFallback`. Additive: new names and optional fields only. The recorded surface grows those four subpaths.
// 2.61.0 also keeps an s2s/1 envelope for its sender to send again (2026-12-02): `.../schemas/s2s` grows the refusal code
// `version` (a 503, retried, where `malformed` dropped it at once), and the queued `S2sMessageSendOutcomeSchema` an
// optional `first`, what an agent's send came to on its first attempt. Additive for a reader: a new enum member and an
// optional field. The recorded surface's s2s schemas digest moves.
// 2.61.0 also words the agent settings' `proceedWithoutAsking` override after the guardrails,
// which now decide it sandbox-wide: `.../schemas/agent` changes a field's description and nothing else. No name, field
// or type moves. The recorded surface's agent schemas digest moves. Its guardrail outcomes' description moves it again
// (2026-12-03): `queue` now says the call waits as a need, and the owner's yes lets the same call run once.
// 2.61.0 also says when a land's generated files are still being written (2026-12-03): `.../schemas/git/git` grows an
// optional `deriving` on `GitChangesSchema`, beside `committing` and `discarding`. Additive: an optional field only. The
// recorded surface's git schemas digest moves.
// 2.61.0 also records what the wire grew by on 2026-12-04, additive names and fields only: `entryTitle` on
// `.../policy/keyring-origins`, `CI_PUSHED_MARK` and its schemas on `.../schemas/ci`, and the digests of `.../schemas/agents`,
// `.../schemas/automations`, `.../schemas/git/git` and `.../schemas/terminal`.
// 2.61.0 also lets an extension draw a key as the editor does (2026-12-03): the wire grows
// `@intentic/sandbox-contract/ids/key-face` (`identityHash`, `nameOfHash`, `faceOfHash`), the face and three-word name a
// key's hash wears, so a sandbox in the Network feed and the same sandbox in Messages wear one face. Additive: a new
// subpath. The recorded surface grows `wireExports`.
// 2.62.0 (2026-12-05) adds `KEYRING_NEED_LIFE_MS` to `@intentic/sandbox-contract/schemas/keyring`.
// The keyring and sandbox use this shared limit to expire unanswered requests after 24 hours.
// 2.63.0 (2026-12-06) adds optional `harnessProfile` to `RoleSchema` in `@intentic/sandbox-contract/schemas/roles`.
// Extensions can read the harness profile a role sets for its conversations.
// 2.64.0 (2026-12-07) records the updated `undelivered` description in `@intentic/sandbox-contract/schemas/s2s`.
// The count covers failed sends until a later message gets through or the contact is heard from again.
// 2.65.0 (2026-12-08) adds `TerminalCloseSchema`, `TerminalReopenSchema` and `TerminalForceQuitSchema` to
// `@intentic/sandbox-contract/schemas/terminal` for terminal close with Undo and force quit.
// 2.66.0 (2026-12-09) lets a backend hear the owner's computers come and go: `permissions.events` takes `devices`, and
// `api.events.onDevices(listener)` hears which computers hold a connection to the sandbox, by connection key, as the
// stream opens and again each time one comes or goes, the whole set each time (the wire's `devices` frame). Main's fix
// agent, whose owner step waited on a computer that went away, is woken when it comes back. Additive: a manifest that
// does not declare it is unchanged, and `fakeExtensionApi` emits the frame. The recorded surface's manifest schema moves.
// 2.67.0 (2026-12-13) adds `GitStopTrackingSchema` and `GitlinkKindSchema` to `@intentic/sandbox-contract/schemas/git/git`
// for Stop Tracking an embedded repository (GitHub issue #69): a change row can say its path is an embedded repository's
// gitlink. Additive. The recorded digests of `.../schemas/git/git` and `.../schemas/git/git-history` move.
// 2.68.0 (2026-12-14) lets an agent card name the feature pack holding its CLI: `pack` on a `kind: "agent"` capability
// contribution, pulled into the rebuild when that card is added and skipped where the base image already bakes the pack,
// as a cli card's `pack` is. Per card, where `contributes.environment` is pulled in by every agent card of the
// extension: the Pi card moved into acp-agents beside OpenCode and Gemini, and names the `pi` pack. Additive: a card
// without it is unchanged, and an older host drops the field and installs nothing for it. The recorded surface's
// manifest schema moves.
// 2.69.0 (2026-12-14) gives a view the host's Share dialog: `api.shareLinks.open({ source, title })` shares a file, folder
// or conversation as a link that opens while the sandbox is off, and `open({ id })` changes who may open one already made.
// The preview extension's Shared links list is its first caller. Additive. The recorded surface grows `api`.
// 2.70.0 (2026-12-14) records the manifest wording for POST /agent, model pins that can name a provider account, and
// the `secrets` reason for scratch files left out of backups. The manifest and the agent, automations, Git and roles
// schema digests move.
// 2.71.0 (2026-12-14) adds optional `extension` to `AgentSummarySchema` in `@intentic/sandbox-contract/schemas/agents`.
// It identifies the workspace extension that opened a conversation and the job it named, if any.
// 2.72.0 (2026-12-14) adds `drawsNatively` to `@intentic/sandbox-contract/models/agent-catalog`.
// It reports whether a provider and harness can generate images with their own tool.
// 2.73.0 (2026-12-15) records sandbox-to-sandbox file sharing in `@intentic/sandbox-contract/schemas/s2s`.
// The wire surface adds a `files` grant, file calls, change notifications and mirror status.
// 2.74.0 (2026-12-15) lets a share carry part of a conversation: `turns` on `ShareCreateSchema` and on a shared
// conversation in `@intentic/sandbox-contract/schemas/share` names the turns it holds, and `ShareTurnSchema`,
// `ShareTurnListSchema`, `ShareTurnsSchema` and `ShareTurnsInputSchema` are the Share dialog's list to pick them from.
// Additive: a share that names none carries the whole conversation, as before.
// 2.75.0 (2026-12-15) records the CI feed's `item` frame in `@intentic/sandbox-contract/schemas/ci`: an issue or pull
// request that moved on a workspace forge, heard by a backend declaring `ci` (`api.events.onCi`). Additive: a backend
// built before it skips the frame it cannot read.
// 2.76.0 (2026-12-16) gives a view the session primitives the editor's own views keep work and saves in, so an extension
// stops keeping its own store for them. `api.operations` files work under a key of the extension's own in the editor's
// operations ledger (`start`, `at`, `under`, `running`, `dismiss`, `watch`, `use`): it outlives the view that started
// it, is busy in every window (`busy`: refuse, queue or coalesce), and raises a receipt when it ends with no view
// watching. `api.autosave` holds a per-record queued save the host sends after its delay and on pagehide, its failure
// kept per sandbox (`save`, `flush`, `forget`, `of`). `api.notify` raises the app's receipts (`report`, `queue`). The
// host namespaces every key under the extension's id. The package exports `operationKey` (a family of typed keys) and
// `rebasedDraft`, `sameDraft` and `sameValue`, the editor's pure rule for moving a draft onto the stored record, and
// `@intentic/extension-api/session-testing` holds `fakeSessionApi`, the three on a ledger a suite drives. Additive: an
// extension that uses none of it is unchanged; one that does sets `engines.intentic` to `^2.76.0`. The recorded surface
// grows `api` and `moduleExports`.
// 2.77.0 (2026-12-16) lets a run outlive the page: `record` on `OperationOptions` (`OperationRecord`, its `leaseMs`) has
// the sandbox keep a record of the run beside the window's ledger. A reload, another browser or another computer is
// handed it as running, with its progress and lines, and cannot start its key a second time; it settles with the
// record, or ends as abandoned once its window stops renewing the claim for `leaseMs`. `fakeSessionApi({ records })`
// shares one `fakeRecords()` between sessions, so a suite stands a second session for a reload or a second computer.
// `OPERATION_RECORD_LEASE_MS` names the lease's default and bounds. Additive: a host that keeps no records runs it as
// the window's own, as before. The recorded surface grows `moduleExports`.
// 2.78.0 (2026-12-16) names the revision a role, an area, a person's row and an automation are stored at, and checks a
// whole-record save against it: `revision` on what `@intentic/sandbox-contract/schemas/roles` and `.../automations`
// list, `RoleWriteSchema` and `RoleConflictSchema` beside them, and two new subpaths, `.../schemas/revisions` (`Saved`,
// `staleRefusal`) and `.../schemas/automation-revisions` (`AutomationWriteSchema`, `AutomationConflictSchema`). A save
// that names a revision the record has moved past is refused (409) with the record as it now stands. Additive: a save
// naming none is taken as before. The recorded roles and automations digests move. The package exports `clashedFields`,
// the fields a draft and the stored record each changed from the base to different values, so an editor can say which
// change of the reader's replaced one made elsewhere; the recorded surface grows `moduleExports`.
// 2.79.0 (2026-12-16) lets the sandbox settle a run's record itself: a task whose work is one sandbox request names its
// record on it, `api.sandbox.rpc.<group>.<call>(input, recordedCall(report.undertaking))`
// (`OperationReport.undertaking`), and a route that serves records (registering a CI runner, the first) holds the
// record while it serves the request and settles it with the answer, or with the refusal under `OperationRecord.failed`
// (the run's `failed` sentence unless said). A page reloaded meanwhile reads how the work ended, not that nobody knows,
// and a lease need not stretch to the work's length. The page's own settle while the request is served, or after,
// changes nothing, and the call waits for its answer however long the work takes. `fakeRecords().serve` stands for the
// sandbox serving such a request, and `fakeSessionApi().unload()` for the page gone. Additive: with no record, or a
// host or sandbox that serves none, `report.undertaking` is undefined and `recordedCall` adds nothing to the call. The
// recorded surface grows `moduleExports`.
// 2.80.0 (2026-12-16) adds `api.terminal.openDevice({ device, container?, title? })` to open and focus a terminal
// on a paired computer, optionally inside a running Docker container. Additive. The surface now records `terminalApi`.
// 2.81.0 (2026-12-19) gathers the problems found in the work into one Inbox: `api.inbox.register(source)` (inbox.ts) hands
// the host an extension's findings in one row grammar (whose move, how bad, the agent on it, the press that puts one on
// it), naming one of its own views as their detail, which leaves the rail for the Inbox's tile. `contributes.tools.inbox`
// (`list`, `brief`) joins a server's findings to the one `inbox` server every turn gets, instead of mounting the server
// under the extension's name; its tools stay reachable from the turn's shell. Additive: `api.inbox` is optional, absent on
// an older host, and a manifest without `tools.inbox` mounts as before. The recorded surface grows `api` and the
// manifest schema.
// 2.82.0 (2026-12-19) gathers what waits on a person into one Asks page: `api.asks.register(source)` (asks.ts) hands the
// host an extension's asks in one grammar (which filter, what is asked, what to read, up to three presses), naming one of
// its own views as where they are handled in depth, which leaves the rail for the Asks tile. The Asks tile counts them.
// `ViewRegistration.asks` stays deprecated and ignored. Additive: `api.asks` is optional, absent on an older host, where
// a view keeps its own tile and badge. The recorded surface grows `api`, and re-records the manifest schema and the CI
// wire schemas, which changed after 2.81.0 was recorded without a version of their own.
// 2.83.0 (2026-12-20) changes words only: the agents wire calls a script's run of subagents a fan-out (`fanout`, once
// `workflow`), and the `modelRoles` point puts a job on a rung of the model ladder on Sandbox ▸ Agent ▸ Jobs. No name, field
// or type moved. The recorded surface re-records the manifest schema and the agents wire schemas, whose descriptions the
// same pass reworded (conversation for session, rung for setup, Connections for Capabilities).
// 2.84.0 (2026-12-20) puts the three axes every automation is read on into the wire: the subpath
// `@intentic/sandbox-contract/schemas/automation-axes` holds `automationAxes` (a saved automation's When / Runs / Lasts),
// `conditionWatchAxes` (a watch an agent armed on its own conversation) and `LOOP_AXES` (a loop), with their types,
// computed from what each kind stores. The automations extension computed them itself until now. Additive: a new
// subpath with no schema of its own, so the recorded surface grows `wireExports` by that one entry.
// 2.85.0 (2026-12-20) adds optional `pressed: true` to `WorkspaceEventSchema` in
// `@intentic/sandbox-contract/schemas/automations`: an `agent.landed` event records that an owner or maintainer pressed
// Land. Additive; the automations wire schema digest moves.
// 2.86.0 (2026-12-20) lets a view read the model ladder: `api.models.rungs()` answers each rung of Sandbox ▸ Agent ▸ Jobs
// (`ModelRung`: its id, the reader's name for it, its preset, and its models in try order as `PickedModel`s, a preset's as
// worked out from what is connected), reactive, empty until the settings are read. Read only: an automation's job is
// placed through the automation's own save. An automation that starts a new agent is such a job now, and the wire's
// automations schemas say so: `setup` on an automation names its rung (in a save, the rung to put it on; in the list, the
// one it is on), `models` and `account` are superseded, and `startsAgent`, `automationJob`, `AUTOMATION_JOB_PREFIX` and
// `AUTOMATION_JOB_SETUP` join its exports. Additive: `api.models.rungs` is optional, absent on an older host. The recorded
// surface grows `modelsApi`, and re-records the automations and automation-revisions wire digests.
// 2.87.0 (2026-12-21) adds optional `task` to `S2sMessagePayloadSchema` and `S2sThreadMessageSchema` in
// `@intentic/sandbox-contract/schemas/s2s`: a message a task's own conversation sent back to the sandbox that handed the
// task over names that task. Additive; the s2s wire schema digest moves.
// 2.88.0 (2026-12-21) lets an extension bring programs with a window to the core Apps view: `contributes.appSources`
// declares it (a label, and the file types it installs from), and `api.apps.serve(handlers)` (`AppsHandlers`) answers the
// view's read (its listings, its fits on the sandbox and each computer, what it installed, its jobs) and every press on
// what it offered (install, install from a file, open, remove, cancel, and optionally lift and fix), reached from the
// daemon alone through the backend host's `POST /apps/<id>` door (`answerAppsRequest` in `/runtime` hands one over, the
// way the door does). The daemon merges the answer with its own Linux apps and the owner's computers into GET /apps
// (`@intentic/sandbox-contract/schemas/native-apps`), and pushes the `apps` runtime domain. Additive: `api.apps` is
// optional, absent on an older host, and `fakeExtensionApi` models `apps(request)`. The recorded surface grows
// `serverApi` and the manifest schema, and the wire's native-apps schemas join it.
// 2.89.0 (2026-12-21) puts the rule for a fix job that starts without a press into the wire: the subpath
// `@intentic/sandbox-contract/state/fixes/auto-fix` holds `jobOnLadder` (whether a job is on a rung of Sandbox ▸ Agent ▸ Jobs,
// which is the switch), `autoFixPicks` and `autoFixRoom` (which findings get an agent now: fresh, never attempted, within
// the bounds) and `AUTO_FIX_LIMITS`, with their types. `PipelineRunSchema` in `@intentic/sandbox-contract/schemas/ci`
// gains optional `fork: true` for a run of a pull request from another repository, which never starts an agent by itself.
// GET /settings/model-roles answers each job with optional `on`, the rung it is on now, and POST /settings/model-roles/own
// lets an extension arrange a job it declares itself: beside another of its own jobs (a job split out of that one stays
// on the rung its work ran on), or off the ladder (an off switch it kept in a setting of its own, carried). Additive: an
// older host answers no `on`, so nothing starts unasked there. The recorded surface grows `wireExports` by the subpath
// and re-records the CI wire digest.
// 2.90.0 (2026-12-21) gives an entry of a model list optional `latest` (`ModelPinSchema` in
// `@intentic/sandbox-contract/schemas/agent`): it runs the newest version of its model its provider lists, and `model` is
// the one it was stored with. Additive: what a run or `api.models.rungs` hands an extension names the model itself, as
// before, and an older host runs the stored one. Re-records the agent, automations, automation-revisions and roles digests.
// 2.91.0 (2026-12-21) retires the free trial: `QueuedMessageSchema` in `@intentic/sandbox-contract/schemas/agent` no longer
// carries `trialRetry` (the sandbox no longer sends words the trial turned away again by itself), and the queue shapes in
// `@intentic/sandbox-contract/schemas/agents` that embed it move with it. The trial's names in `models/agent-catalog`
// stay exported, since conversations that ran on it still carry its id. Nothing an extension sends changes; a reader
// parsing an older daemon's queue drops the field. The recorded surface re-records the agent and agents wire digests.
// 2.92.0 (2026-12-21) lets a backend put an agent on a problem it found and follow it: `api.problems.source({ job, owed })`
// (problems.ts), one source for each job of its own, hands back a desk whose `start` opens, continues or leaves alone an
// attempt as whoever pressed, whose `owed` problems the sandbox starts agents on without a press within bounds every source
// shares, and whose `wake` hands a problem to the automations on the extension's own listener and answers the conversation
// it opened. The rule 2.89.0 put on the wire for it (`state/fixes/auto-fix`) is the sandbox's own now and left the wire,
// save `jobOnLadder` (`state/fixes/job-on-ladder`), for a job an extension starts by its own policy: nothing outside this
// repository had imported it. `fakeExtensionApi` keeps every attempt asked for (`attempts`) and asks what is owed under a
// job (`owed`, `openOwed`).
// 2.93.0 (2026-12-23) lets a manifest say what people call the extension and what it does for them: optional `title` (60
// characters) and `description` (200), which Sandbox ▸ Extensions lists and searches it by, installed or not, and which the
// registry's nightly scan copies into a new listing. Additive: a manifest without them reads as its `name` in words, and an
// older host ignores both, so neither needs a higher `engines.intentic` floor. The recorded surface grows the manifest.
// 2.94.0 (2026-12-23) lets an extension keep notes without drawing or tidying them: `contributes.notes` names the folder of
// markdown notes agents look up, the extension's own string setting that may point elsewhere, and the command that prints
// one note. The host lists them under Agent > Instructions > Memory with how many conversations opened each, shows a note a
// turn wrote under its answer, and removes one nobody opened in a long while from the declared folder, never from a folder
// the setting points at. A power of its own, approved at install. Additive: an older host ignores the declaration, so an
// extension that gives up its own list for this one raises its `engines.intentic` floor to here. The recorded surface grows
// the manifest schema.
// 2.95.0 (2026-12-23) moves what extensions kept beside the sandbox's own services onto those services. A string setting
// (`contributes.settings`) may be `multiline`, drawn as a box of lines; an older host draws one line, as before.
// `@intentic/extension-ui` gains `MomentField`, a day and a time of day as one moment, with `localInputOf` and `instantOf`
// between that text and an instant. An app source's `fix` is told who pressed (`AppsCallContext.caller`), so the agent it
// starts is theirs; `answerAppsRequest` in `/runtime` and the fake's `apps` take them. `api.work.at(at, label, run)`
// promises work for a moment under `permissions.work` (a retry, a re-run): nothing waits for it, and a sandbox that sleeps
// is started again shortly before it, where a timer of the extension's own slept through its moment. On the wire,
// `POST /agent` takes `sendAfterEnd` beside `sendAfter`: the message waits for that conversation to be over, however it
// ended, where `sendAfter` alone waits for its work to land, so an extension can open sessions a few at a time.
// `api.workspace.document(path, options)` is `api.document` for a record kept among the workspace's own files, which an
// extension otherwise writes by hand. An extension that relies on any of it raises its `engines.intentic` floor to here.
// 2.96.0 (2026-12-24) lets an extension say what it handed the sandbox came in as, for the owner's blocks: a problem
// (`api.problems`) and an owed row take optional `parameters` (an account, an address, a fork, each by the service's own
// permanent id), a problem also `others` (whose words its brief carries) and `url`, an owed row `title` and `url`. A
// listener message takes the same (`parameters`, `others`, `item`). An agent that meets abuse flags one of them, and the
// sandbox then starts no agent by itself on what comes in as it. The shapes and their builders are the wire subpath
// `protocol/doors/input-parameters`. Additive: an older host ignores them, and a message without them is known by its
// author where its listener declares the author's id as one the service vouches for (`sender`).
// 2.97.0 (2026-12-24): `@intentic/extension-ui` gains `shownAddress`, one of the sandbox's own addresses as its owner reads
// it, on their own domain once the sandbox answers at one. `AddressField` shows, copies and opens that one by itself, so
// only a link an extension draws of its own needs it. Additive: an extension that imports it raises its `engines.intentic`
// floor to here.
// 2.98.0 (2026-12-26): `@intentic/extension-ui` gains `useRemembered` (and its type `Keep`), a ref that is still what its
// reader left it at when they come back to the view: a filter for the working day, a place over a weekend, a look for good.
// What a view says in its address needs none of it, since the shell now leads its tile back to the address last left there;
// a key named repo, scope, shelf, filter, show, order, view, window, source, company or q is read as what the list is
// narrowed to and stays when the tile is pressed again, any other as what is open and closes. `useRailMemory` takes the same
// kinds as a fourth argument, keeps a place unless told otherwise, and keeps it per sandbox. Additive: an extension that
// imports `useRemembered` raises its `engines.intentic` floor to here.
// 2.99.0 (2026-12-26): `@intentic/extension-ui` gains what keeps a reader's typing. `useKeptForm` (its type `KeptForm`, and
// `leftOpen`) and `useTrimmedDraft` hold the words of a form that was left unsaved until its writer comes back;
// `<LeaveAsk :when>` asks before the page or the dialog around it is left, for a form that holds a password, a key or a
// token, which are never kept. `fixStanceWords` says a fix stance (`fixStance`) in the reader's language. `useOwnPageBar`
// takes down the bar the phone app draws over a page while a screen with a bar of its own stands. Additive: an extension
// that imports any of them raises its `engines.intentic` floor to here.
// 2.100.0 (2026-12-27) lets a listener say which of its events are never lost while nothing listens: `catchesUp` on an entry
// of `contributes.listener.events` promises that the service keeps them and the gateway dispatches every one since the last
// it told. An automation on such an event may name how long a message may wait (`maxDelayMinutes`), and a sandbox on its
// owner's computer then sleeps in between and wakes to look, where it otherwise stays awake. Additive: an older host ignores
// it and stays awake, so it needs no higher `engines.intentic` floor. The recorded surface grows the manifest schema.
// 2.101.0 (2026-12-28): `@intentic/extension-ui` gains `SandboxMark`, a sandbox's logo for a view that holds only its address
// (who deployed a stack), its name on a hover, and `sandboxFaceOf` (its type `SandboxFace`), that name and logo for words of
// the view's own. The editor looks both up in the reader's own list, which no extension is handed: a sandbox without a logo
// is its initial, one the reader does not know a plain glyph and undefined. Additive: an extension that imports either
// raises its `engines.intentic` floor to here.
// 2.102.0 (2026-12-28) lets a card say how its platform counts a message and which accounts may write a longer one:
// `messageCount` and `longerMessages` in its `channel` facts. A card declaring its count has its limit held, so the
// approvals queue refuses a yes to a post past it, where a card with `messageLimit` alone still only warns. Additive: an
// older host ignores both and warns, so it needs no higher `engines.intentic` floor. The recorded surface grows the
// manifest schema.
// 2.103.0 (2026-12-28) lets the Inbox hold what goes wrong with things that run: the `operations` facet of an
// `InboxFinding`, and `ownTile` on an `InboxSource`, whose view then keeps its tile on the rail instead of becoming one of
// the Inbox's places. Additive: an older host draws the facet with no glyph and moves the view, so an extension that uses
// either raises its `engines.intentic` floor to here or asks `api.apiVersion` first. The recorded surface is unchanged.
// 2.104.0 (2026-12-28) lets an extension be one of the sandbox's apps: `app` as a view's `surface`, listed with its programs
// and opened alone, its window the view's whole. An older host refuses a manifest that names it, so an extension that uses it
// raises its `engines.intentic` floor to here. The recorded surface grows the manifest schema.
// 2.105.0 (2026-12-30) says when an Inbox finding goes away once its fix is in: `clearing` on an `InboxFinding` files it
// under a heading of its own, with `owes` naming what takes it away, and `done` with `InboxSource.done` draws the press that
// takes away one that does not leave by itself. Additive: an older host ignores both and files the finding by its `move`,
// so neither needs a higher `engines.intentic` floor. The recorded surface is unchanged.
// 2.106.0 (2026-12-30) says why a finding is still in the Inbox after an agent was on it: `outcome` on an `InboxFinding` is
// the step the agent left the reader and its reason, drawn whole under the row. Additive: an older host ignores it and draws
// `owes`, so it needs no higher `engines.intentic` floor. The recorded surface is unchanged.
// 2.107.0 (2026-12-30) lets an owed problem (`api.problems`) say it is `urgent`: what was found through the day now
// waits for one batch a night, and one that is urgent still starts at once. Additive: an older host ignores it and starts
// every one at once, so it needs no higher `engines.intentic` floor. The recorded surface is unchanged.
// 2.108.0 (2026-12-30): `@intentic/extension-ui` gains the parts an extension drew by hand: `Meter` (a bar that fills),
// `ChoiceRows` (one answer of a few, each with its line), `StandsAs` (a state as its mark and word), `DropZone` and
// `Divider`; and the kit's `ui` gains the roles `dot`, `disc`, `menuRow`, `value`, `token`, `output` and `region`. The
// record now dates the recipes too (`uiRecipes`), since calling one a host lacks throws as the view draws. Additive: an
// extension that imports a part raises its `engines.intentic` floor to here; one that wants only the roles and still
// opens on older editors takes `ui` from the new subpath `@intentic/extension-ui/roles`, which carries them along.
// 2.109.0 (2026-12-31) puts the Inbox's findings that wait on the reader on the Agents board, one card in its Attention
// lane, and takes the count off the Inbox's tile: `startsAs` on an `InboxFinding` names the conversation an agent would run
// in, so the host knows one that waits for the night's agents and draws it once. Additive: an older host ignores it, so it
// needs no higher `engines.intentic` floor. The recorded surface is unchanged.
// 2.110.0 (2026-12-31) lets a declared process run in the extension host beside others instead of as a process of its own:
// `contributes.processes[].module` names the module its `command` runs, which exports `startProcess({ env })`
// (`ExtensionProcessModule` in the runtime). A connector's gateway then costs a few megabytes where a process cost seventy.
// Additive: `command` stays required, and an older host, or one that cannot run the module, runs it as before, so it needs
// no higher `engines.intentic` floor. The recorded surface grows the manifest schema.
// 2.111.0 (2026-12-31) lets a view show what changed without leaving it: `api.workspace.showChanges(changes)` opens a set
// of files over the page, their list beside the app's own diff viewer, each file read as it is looked at (`ShownChanges`,
// `ShownChange`). `openDiff` still opens one file as a tab of the editor area. Additive: an extension that calls it raises
// its `engines.intentic` floor to here. The recorded surface grows `workspaceApi`.
// 2.112.0 (2026-12-31) lets an extension list whom it talks with on the Contacts page: `api.contacts.register(source)` hands
// over rows under a heading of the source's own (`ContactEntry`: a name, the last thing said, what waits on a person), each
// opening one of the extension's side views as its conversation (`ContactSource`). Additive: `api.contacts` is absent on an
// older host, so an extension that asks for it first needs no higher `engines.intentic` floor. The recorded surface grows
// `api`.
// 2.113.0 (2026-12-31) lets a side view stand under one bar: `<SideBarTools>` of @intentic/extension-ui puts its own tools in
// the side panel's bar, beside its tab, and its tab says how the thing stands (`tone` on a `SideViewLabel`, worn by the
// glyph) and lists its facts on hover (`facts`), so no view draws a second bar to say either. Additive: an older host
// ignores the two label members, and an extension that imports the part raises its `engines.intentic` floor to here. The
// recorded surface grows `uiKitExports`.
// 2.114.0 (2027-01-01) lets the Agents board hold all there is to an ask, so a source needs no page of its own: `card` on an
// `AskSource` draws one opened in place, with its own presses, and `ahead` and `settled` hand over what was said yes to and
// is still to happen (rows of Up next) and what was done (a panel at Finished's foot), each an `AnsweredAsk`. `view` and
// `open` are optional beside them. An older host refuses a source that names no view and draws none of the three, so an
// extension that leaves its view out raises its `engines.intentic` floor to here. The recorded surface is unchanged.
// 2.115.0 (2027-01-01) lets a backend wait for a slow answer: `patient` on `api.daemon.request` ends the call at its
// `signal` alone, where Node's fetch gives up on any answer after five minutes of its own (`DaemonRequestInit`). Additive:
// an older host ignores it and the five minutes hold, so it needs no higher `engines.intentic` floor. The recorded surface
// is unchanged.
// 2.116.0 (2027-01-01) lets a finding be named as a session is: `short` on an `InboxFinding` (`InboxShort`) is what it is about
// and what is wrong with it, drawn strong and quiet in place of its title, and the `outcome` under a row is one line that opens
// to the whole. Additive: an older host ignores `short` and draws the title, so it needs no higher `engines.intentic` floor.
// The recorded surface is unchanged.
export const extensionApiVersion = "2.116.0";
